#include "model/MarkdownBlockModel.h"

#include "core/DocumentEmbeds.h"

#include <QHash>
#include <QRegularExpression>
#include <QSet>
#include <QUuid>
#include <algorithm>
#include <utility>

namespace nt::document_editor {

namespace {

bool isTableDividerLine(const QString &line) {
    static const QRegularExpression kDivider(
        QStringLiteral(R"(^\s*\|?(?:\s*:?-{1,}:?\s*\|)+\s*:?-{1,}:?\s*\|?\s*$)"));
    return kDivider.match(line).hasMatch();
}

std::vector<QString> splitTableCells(const QString &line) {
    QString trimmed = line.trimmed();
    if (trimmed.startsWith(QLatin1Char('|'))) {
        trimmed.remove(0, 1);
    }
    if (trimmed.endsWith(QLatin1Char('|'))) {
        // Count trailing backslashes before the final pipe.
        qsizetype backslashes = 0;
        for (qsizetype i = trimmed.size() - 2; i >= 0 && trimmed.at(i) == QLatin1Char('\\'); --i) {
            ++backslashes;
        }
        if ((backslashes % 2) == 0) {
            trimmed.chop(1);
        }
    }

    std::vector<QString> cells;
    QString current;
    for (qsizetype i = 0; i < trimmed.size(); ++i) {
        const QChar ch = trimmed.at(i);
        if (ch == QLatin1Char('\\') && i + 1 < trimmed.size() && trimmed.at(i + 1) == QLatin1Char('|')) {
            current.append(QLatin1StringView("\\|"));
            ++i;
        } else if (ch == QLatin1Char('|')) {
            cells.push_back(current.trimmed());
            current.clear();
        } else {
            current.append(ch);
        }
    }
    cells.push_back(current.trimmed());

    // Unescape cell pipes matching documentTransformers.ts ($createCell).
    static const QRegularExpression kEscapedPipe(QStringLiteral(R"((\\+)\|)"));
    for (QString &cell : cells) {
        QString out;
        qsizetype last = 0;
        auto it = kEscapedPipe.globalMatch(cell);
        while (it.hasNext()) {
            const auto m = it.next();
            out.append(cell.mid(last, m.capturedStart() - last));
            const qsizetype runLen = m.capturedLength(1);
            out.append(QString((runLen - 1) / 2, QLatin1Char('\\')));
            out.append(QLatin1Char('|'));
            last = m.capturedEnd();
        }
        out.append(cell.mid(last));
        cell = out;
    }
    return cells;
}

QString escapeTableCell(const QString &raw) {
    QString singleLine = raw;
    singleLine.replace(QLatin1StringView("\r\n"), QLatin1StringView(" "));
    singleLine.replace(QLatin1Char('\n'), QLatin1Char(' '));
    singleLine.replace(QLatin1Char('\r'), QLatin1Char(' '));

    static const QRegularExpression kPipe(QStringLiteral(R"((\\*)\|)"));
    QString out;
    qsizetype last = 0;
    auto it = kPipe.globalMatch(singleLine);
    while (it.hasNext()) {
        const auto m = it.next();
        out.append(singleLine.mid(last, m.capturedStart() - last));
        const QString run = m.captured(1);
        out.append(run);
        out.append(run);
        out.append(QLatin1StringView("\\|"));
        last = m.capturedEnd();
    }
    out.append(singleLine.mid(last));
    return out;
}

QString serializeTableRows(const std::vector<std::vector<QString>> &rows) {
    if (rows.empty()) {
        return {};
    }
    std::size_t colCount = 0;
    for (const auto &row : rows) {
        colCount = std::max(colCount, row.size());
    }
    if (colCount == 0) {
        colCount = 1;
    }

    QStringList lines;
    for (std::size_t r = 0; r < rows.size(); ++r) {
        QStringList cells;
        cells.reserve(static_cast<qsizetype>(colCount));
        for (std::size_t c = 0; c < colCount; ++c) {
            const QString val = c < rows[r].size() ? rows[r][c] : QString();
            cells.append(escapeTableCell(val));
        }
        lines.append(QStringLiteral("| %1 |").arg(cells.join(QStringLiteral(" | "))));
        if (r == 0) {
            QStringList sep;
            sep.reserve(static_cast<qsizetype>(colCount));
            for (std::size_t c = 0; c < colCount; ++c) {
                sep.append(QStringLiteral("---"));
            }
            lines.append(QStringLiteral("| %1 |").arg(sep.join(QStringLiteral(" | "))));
        }
    }
    return lines.join(QLatin1Char('\n'));
}

QString stripInlineMarkdownForPlainText(const QString &input) {
    QString out = input;
    // Links: [label](url) -> label
    static const QRegularExpression kLink(QStringLiteral(R"(!?\[([^\]]*)\]\([^)]*\))"));
    out.replace(kLink, QStringLiteral(R"(\1)"));
    // Inline code backticks
    out.remove(QLatin1Char('`'));
    // Bold/italic/strikethrough delimiters
    static const QRegularExpression kDelims(QStringLiteral(R"((\*\*\*|\*\*|\*|___|__|~~))"));
    out.remove(kDelims);
    // Backslash escapes
    static const QRegularExpression kEscape(QStringLiteral(R"(\\([\\`*_{}\[\]()#+\-.!~|>=]))"));
    out.replace(kEscape, QStringLiteral(R"(\1)"));
    return out.trimmed();
}

QString escapeAltText(const QString &alt) {
    QString out;
    out.reserve(alt.size());
    for (const QChar ch : alt) {
        if (ch == QLatin1Char('\\') || ch == QLatin1Char('[') || ch == QLatin1Char(']')) {
            out.append(QLatin1Char('\\'));
        }
        out.append(ch);
    }
    return out;
}

QString unescapeAltText(const QString &alt) {
    QString out;
    out.reserve(alt.size());
    for (qsizetype i = 0; i < alt.size(); ++i) {
        if (alt.at(i) == QLatin1Char('\\') && i + 1 < alt.size()) {
            const QChar next = alt.at(i + 1);
            if (next == QLatin1Char('\\') || next == QLatin1Char('[') || next == QLatin1Char(']')) {
                out.append(next);
                ++i;
                continue;
            }
        }
        out.append(alt.at(i));
    }
    return out;
}

QString formatEmbedMarkdown(const QString &src, const QString &alt, const QString &title) {
    if (title.isEmpty()) {
        return QStringLiteral("![%1](%2)").arg(escapeAltText(alt), src);
    }
    QString escapedTitle = title;
    escapedTitle.replace(QLatin1Char('"'), QStringLiteral("\\\""));
    return QStringLiteral("![%1](%2 \"%3\")").arg(escapeAltText(alt), src, escapedTitle);
}

QString detectListType(const QString &text) {
    static const QRegularExpression kTask(
        QStringLiteral(R"(^[ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[[ xX]\](?:[ \t]|$))"));
    static const QRegularExpression kNumbered(QStringLiteral(R"(^[ \t]*\d{1,9}[.)](?:[ \t]|$))"));
    static const QRegularExpression kBullet(QStringLiteral(R"(^[ \t]*[-*+](?:[ \t]|$))"));

    const QString firstLine = text.section(QLatin1Char('\n'), 0, 0);
    if (kTask.match(firstLine).hasMatch()) {
        return QStringLiteral("check");
    }
    if (kNumbered.match(firstLine).hasMatch()) {
        return QStringLiteral("numbered");
    }
    if (kBullet.match(firstLine).hasMatch()) {
        return QStringLiteral("bullet");
    }
    return QStringLiteral("bullet");
}

QString stripBlockPrefixFromLine(const QString &line, MarkdownBlockKind kind) {
    if (kind == MarkdownBlockKind::Heading) {
        static const QRegularExpression kAtx(
            QStringLiteral(R"(^ {0,3}#{1,6}(?:[ \t]+(.*?))?(?:[ \t]+#+[ \t]*)?$)"));
        const auto m = kAtx.match(line);
        if (m.hasMatch()) {
            return m.captured(1);
        }
        return line;
    }
    if (kind == MarkdownBlockKind::Quote) {
        static const QRegularExpression kQuote(QStringLiteral(R"(^ {0,3}(?:>[ \t]?)+)"));
        QString copy = line;
        copy.remove(kQuote);
        return copy;
    }
    if (kind == MarkdownBlockKind::List) {
        static const QRegularExpression kListPrefix(
            QStringLiteral(R"(^[ \t]*(?:[-*+]|\d{1,9}[.)])(?:[ \t]+\[[ xX]\])?[ \t]?)"));
        QString copy = line;
        copy.remove(kListPrefix);
        return copy;
    }
    return line;
}

QString stripBlockPrefixes(const BlockEntry &entry) {
    if (entry.rawKind == MarkdownBlockKind::Fence) {
        return entry.codeBody;
    }
    if (entry.rawKind == MarkdownBlockKind::Heading) {
        const QStringList lines = entry.sourceText.split(QLatin1Char('\n'));
        if (lines.size() == 2) {
            static const QRegularExpression kSetext(QStringLiteral(R"(^ {0,3}(?:=+|-+)[ \t]*$)"));
            if (kSetext.match(lines.at(1)).hasMatch()) {
                return lines.at(0).trimmed();
            }
        }
        return stripBlockPrefixFromLine(lines.value(0), MarkdownBlockKind::Heading);
    }
    const QStringList lines = entry.sourceText.split(QLatin1Char('\n'));
    QStringList stripped;
    stripped.reserve(lines.size());
    for (const QString &line : lines) {
        stripped.append(stripBlockPrefixFromLine(line, entry.rawKind));
    }
    return stripped.join(QLatin1Char('\n'));
}

QString detectFenceMarker(const QString &firstLine) {
    const QString trimmed = firstLine.trimmed();
    if (trimmed.startsWith(QLatin1StringView("~~~"))) {
        qsizetype len = 0;
        while (len < trimmed.size() && trimmed.at(len) == QLatin1Char('~')) {
            ++len;
        }
        return QString(len, QLatin1Char('~'));
    }
    if (trimmed.startsWith(QLatin1StringView("```"))) {
        qsizetype len = 0;
        while (len < trimmed.size() && trimmed.at(len) == QLatin1Char('`')) {
            ++len;
        }
        return QString(len, QLatin1Char('`'));
    }
    return QStringLiteral("```");
}

QString formatCodeBlockMarkdown(
    const QString &language,
    const QString &code,
    const QString &preferredMarker) {
    QChar fenceChar = preferredMarker.startsWith(QLatin1Char('~')) ? QLatin1Char('~') : QLatin1Char('`');
    qsizetype fenceLen = std::max<qsizetype>(3, preferredMarker.size());

    // Ensure closing fence is longer than any run of fenceChar in body.
    qsizetype run = 0;
    for (const QChar ch : code) {
        if (ch == fenceChar) {
            ++run;
            if (run >= fenceLen) {
                fenceLen = run + 1;
            }
        } else {
            run = 0;
        }
    }
    const QString marker(fenceLen, fenceChar);
    const QString cleanLang = language.trimmed();
    if (code.isEmpty()) {
        return QStringLiteral("%1%2\n%1").arg(marker, cleanLang);
    }
    return QStringLiteral("%1%2\n%3\n%1").arg(marker, cleanLang, code);
}

}  // namespace

MarkdownBlockModel::MarkdownBlockModel(QObject *parent) : QAbstractListModel(parent) {}

int MarkdownBlockModel::rowCount(const QModelIndex &parent) const {
    if (parent.isValid()) {
        return 0;
    }
    return static_cast<int>(m_entries.size());
}

QVariant MarkdownBlockModel::data(const QModelIndex &index, int role) const {
    if (!index.isValid() || index.row() < 0 ||
        index.row() >= static_cast<int>(m_entries.size())) {
        return {};
    }
    const BlockEntry &entry = m_entries[static_cast<std::size_t>(index.row())];
    switch (role) {
    case BlockIdRole:
        return entry.id;
    case KindRole:
        return entry.kind;
    case SourceTextRole:
        return entry.sourceText;
    case GapRole:
        return entry.gap;
    case DirtyRole:
        return entry.dirty;
    case HeadingLevelRole:
        return entry.headingLevel;
    case HeadingTextRole:
        return entry.headingText;
    case ListTypeRole:
        return entry.listType;
    case CodeLanguageRole:
        return entry.codeLanguage;
    case CodeBodyRole:
        return entry.codeBody;
    case TableRowCountRole:
        return static_cast<int>(entry.tableRows.size());
    case TableColumnCountRole:
        return entry.tableRows.empty() ? 0 : static_cast<int>(entry.tableRows.front().size());
    case EmbedSrcRole:
        return entry.embedSrc;
    case EmbedAltRole:
        return entry.embedAlt;
    case EmbedTitleRole:
        return entry.embedTitle;
    case EmbedKindRole:
        return entry.embedKind;
    case ResourceKindRole:
        return entry.resourceKind;
    case ResourceIdRole:
        return entry.resourceId;
    case ResourceSubTargetRole:
        return entry.resourceSubTarget;
    case RawPreservedRole:
        return entry.rawPreserved;
    case ChangeKindRole:
        return entry.changeKind;
    case SelectedRole:
        return entry.selected;
    case SelectionStartRole:
        return entry.selectionStart;
    case SelectionEndRole:
        return entry.selectionEnd;
    default:
        return {};
    }
}

QHash<int, QByteArray> MarkdownBlockModel::roleNames() const {
    static const QHash<int, QByteArray> kRoles = {
        {BlockIdRole, "blockId"},
        {KindRole, "kind"},
        {SourceTextRole, "sourceText"},
        {GapRole, "gap"},
        {DirtyRole, "dirty"},
        {HeadingLevelRole, "headingLevel"},
        {HeadingTextRole, "headingText"},
        {ListTypeRole, "listType"},
        {CodeLanguageRole, "codeLanguage"},
        {CodeBodyRole, "codeBody"},
        {TableRowCountRole, "tableRowCount"},
        {TableColumnCountRole, "tableColumnCount"},
        {EmbedSrcRole, "embedSrc"},
        {EmbedAltRole, "embedAlt"},
        {EmbedTitleRole, "embedTitle"},
        {EmbedKindRole, "embedKind"},
        {ResourceKindRole, "resourceKind"},
        {ResourceIdRole, "resourceId"},
        {ResourceSubTargetRole, "resourceSubTarget"},
        {RawPreservedRole, "rawPreserved"},
        {ChangeKindRole, "changeKind"},
        {SelectedRole, "selected"},
        {SelectionStartRole, "selectionStart"},
        {SelectionEndRole, "selectionEnd"},
    };
    return kRoles;
}

void MarkdownBlockModel::setMutationHooks(
    BeforeMutationHook beforeHook,
    AfterMutationHook afterHook) {
    m_beforeMutation = std::move(beforeHook);
    m_afterMutation = std::move(afterHook);
}

void MarkdownBlockModel::setIdGenerator(std::function<QString()> generator) {
    m_idGenerator = std::move(generator);
}

QString MarkdownBlockModel::generateBlockId() {
    return QUuid::createUuid().toString(QUuid::Id128);
}

QString MarkdownBlockModel::nextId() const {
    if (m_idGenerator) {
        return m_idGenerator();
    }
    return generateBlockId();
}

void MarkdownBlockModel::notifyBeforeMutation(const QString &coalesceKey) {
    if (m_beforeMutation) {
        m_beforeMutation(coalesceKey);
    }
}

void MarkdownBlockModel::notifyAfterMutation(const QString &activeBlockId) {
    if (m_afterMutation) {
        m_afterMutation(activeBlockId);
    }
}

BlockEntry MarkdownBlockModel::parseBlockEntry(const MarkdownBlock &block, bool dirty) {
    BlockEntry entry;
    entry.id = block.id;
    entry.rawKind = block.kind;
    entry.kind = markdownBlockKindToString(block.kind);
    entry.sourceText = block.text;
    entry.gap = block.gap;
    entry.dirty = dirty;

    switch (block.kind) {
    case MarkdownBlockKind::Heading: {
        const QStringList lines = block.text.split(QLatin1Char('\n'));
        if (lines.size() >= 2) {
            const QString second = lines.at(1).trimmed();
            if (!second.isEmpty() && second.at(0) == QLatin1Char('=')) {
                entry.headingLevel = 1;
                entry.headingText = stripInlineMarkdownForPlainText(lines.at(0));
                break;
            }
            if (!second.isEmpty() && second.at(0) == QLatin1Char('-')) {
                entry.headingLevel = 2;
                entry.headingText = stripInlineMarkdownForPlainText(lines.at(0));
                break;
            }
        }
        static const QRegularExpression kAtx(
            QStringLiteral(R"(^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+[ \t]*)?$)"));
        const auto m = kAtx.match(lines.value(0));
        if (m.hasMatch()) {
            entry.headingLevel = static_cast<int>(m.capturedLength(1));
            entry.headingText = stripInlineMarkdownForPlainText(m.captured(2));
        } else {
            entry.headingLevel = 1;
            entry.headingText = stripInlineMarkdownForPlainText(block.text);
        }
        break;
    }
    case MarkdownBlockKind::Fence: {
        const QStringList lines = block.text.split(QLatin1Char('\n'));
        if (!lines.isEmpty()) {
            const QString openLine = lines.first();
            entry.fenceMarker = detectFenceMarker(openLine);
            const QString trimmed = openLine.trimmed();
            const QString info = trimmed.mid(entry.fenceMarker.size()).trimmed();
            entry.codeLanguage = info.section(QRegularExpression(QStringLiteral(R"(\s+)")), 0, 0);

            qsizetype bodyEnd = lines.size();
            if (lines.size() >= 2) {
                const QString lastTrimmed = lines.last().trimmed();
                const QChar fc = entry.fenceMarker.at(0);
                bool isClose = lastTrimmed.size() >= entry.fenceMarker.size();
                for (const QChar c : lastTrimmed) {
                    if (c != fc) {
                        isClose = false;
                        break;
                    }
                }
                if (isClose) {
                    bodyEnd = lines.size() - 1;
                }
            }
            QStringList bodyLines;
            for (qsizetype i = 1; i < bodyEnd; ++i) {
                bodyLines.append(lines.at(i));
            }
            entry.codeBody = bodyLines.join(QLatin1Char('\n'));
        }
        break;
    }
    case MarkdownBlockKind::Table: {
        const QStringList lines = block.text.split(QLatin1Char('\n'));
        const bool hasDivider = lines.size() >= 2 && isTableDividerLine(lines.at(1));
        std::size_t maxCols = 0;
        for (qsizetype i = 0; i < lines.size(); ++i) {
            if (hasDivider && i == 1) {
                continue;
            }
            if (lines.at(i).trimmed().isEmpty()) {
                continue;
            }
            auto row = splitTableCells(lines.at(i));
            maxCols = std::max(maxCols, row.size());
            entry.tableRows.push_back(std::move(row));
        }
        for (auto &row : entry.tableRows) {
            row.resize(maxCols);
        }
        break;
    }
    case MarkdownBlockKind::List:
        entry.listType = detectListType(block.text);
        break;
    case MarkdownBlockKind::Paragraph: {
        const QString trimmed = block.text.trimmed();
        if (!trimmed.contains(QLatin1Char('\n'))) {
            static const QRegularExpression kStandaloneEmbed(
                QStringLiteral(R"RE(^!\[((?:\\.|[^\]\\])*)\]\(([^()\s]+)(?:\s+"([^"]*)")?\)$)RE"));
            const auto m = kStandaloneEmbed.match(trimmed);
            if (m.hasMatch()) {
                entry.kind = QStringLiteral("embed");
                entry.embedAlt = unescapeAltText(m.captured(1));
                entry.embedSrc = m.captured(2);
                entry.embedTitle = m.captured(3);
                if (const auto uri = parseResourceUri(entry.embedSrc)) {
                    entry.resourceKind = resourceKindToString(uri->kind);
                    entry.resourceId = uri->id;
                    if (uri->subTarget.has_value()) {
                        entry.resourceSubTarget = QStringLiteral("%1=%2")
                                                      .arg(uri->subTarget->key, uri->subTarget->value);
                    }
                }
                if (parseResourceEmbedSrc(entry.embedSrc).has_value()) {
                    entry.embedKind = QStringLiteral("resource");
                } else if (const auto ek = embedKindFromSrc(entry.embedSrc)) {
                    entry.embedKind = documentEmbedKindToString(*ek);
                } else if (!entry.resourceKind.isEmpty()) {
                    entry.embedKind = QStringLiteral("image");
                }
            }
        }
        break;
    }
    case MarkdownBlockKind::FrontMatter:
    case MarkdownBlockKind::Html:
    case MarkdownBlockKind::IndentedCode:
    case MarkdownBlockKind::Definition:
        entry.rawPreserved = true;
        break;
    case MarkdownBlockKind::Rule:
    case MarkdownBlockKind::Quote:
        break;
    }
    return entry;
}

QList<int> MarkdownBlockModel::diffEntryRoles(const BlockEntry &a, const BlockEntry &b) const {
    QList<int> roles;
    if (a.id != b.id) {
        roles.append(BlockIdRole);
    }
    if (a.kind != b.kind) {
        roles.append(KindRole);
    }
    if (a.sourceText != b.sourceText) {
        roles.append(SourceTextRole);
    }
    if (a.gap != b.gap) {
        roles.append(GapRole);
    }
    if (a.dirty != b.dirty) {
        roles.append(DirtyRole);
    }
    if (a.headingLevel != b.headingLevel) {
        roles.append(HeadingLevelRole);
    }
    if (a.headingText != b.headingText) {
        roles.append(HeadingTextRole);
    }
    if (a.listType != b.listType) {
        roles.append(ListTypeRole);
    }
    if (a.codeLanguage != b.codeLanguage) {
        roles.append(CodeLanguageRole);
    }
    if (a.codeBody != b.codeBody) {
        roles.append(CodeBodyRole);
    }
    if (a.tableRows != b.tableRows) {
        roles.append(TableRowCountRole);
        roles.append(TableColumnCountRole);
    }
    if (a.embedSrc != b.embedSrc) {
        roles.append(EmbedSrcRole);
    }
    if (a.embedAlt != b.embedAlt) {
        roles.append(EmbedAltRole);
    }
    if (a.embedTitle != b.embedTitle) {
        roles.append(EmbedTitleRole);
    }
    if (a.embedKind != b.embedKind) {
        roles.append(EmbedKindRole);
    }
    if (a.resourceKind != b.resourceKind) {
        roles.append(ResourceKindRole);
    }
    if (a.resourceId != b.resourceId) {
        roles.append(ResourceIdRole);
    }
    if (a.resourceSubTarget != b.resourceSubTarget) {
        roles.append(ResourceSubTargetRole);
    }
    if (a.rawPreserved != b.rawPreserved) {
        roles.append(RawPreservedRole);
    }
    if (a.changeKind != b.changeKind) {
        roles.append(ChangeKindRole);
    }
    if (a.selected != b.selected) {
        roles.append(SelectedRole);
    }
    if (a.selectionStart != b.selectionStart) {
        roles.append(SelectionStartRole);
    }
    if (a.selectionEnd != b.selectionEnd) {
        roles.append(SelectionEndRole);
    }
    return roles;
}

void MarkdownBlockModel::reconcile(const MarkdownBlockDocument &nextDoc, bool markClean) {
    const int previousCount = count();
    m_leading = nextDoc.leading;

    // Build set of surviving block IDs (first occurrence wins if duplicates ever appear).
    QSet<QString> nextIds;
    nextIds.reserve(nextDoc.blocks.size());
    for (const auto &block : nextDoc.blocks) {
        nextIds.insert(block.id);
    }

    // 1. Remove blocks not present in nextDoc (batched back-to-front).
    int row = static_cast<int>(m_entries.size()) - 1;
    while (row >= 0) {
        if (!nextIds.contains(m_entries[static_cast<std::size_t>(row)].id)) {
            int first = row;
            while (first > 0 &&
                   !nextIds.contains(m_entries[static_cast<std::size_t>(first - 1)].id)) {
                --first;
            }
            beginRemoveRows(QModelIndex(), first, row);
            m_entries.erase(
                m_entries.begin() + first,
                m_entries.begin() + row + 1);
            endRemoveRows();
            row = first - 1;
        } else {
            --row;
        }
    }

    // 2. Align order, insert missing rows, and update changed rows in place.
    for (int target = 0; target < static_cast<int>(nextDoc.blocks.size()); ++target) {
        const MarkdownBlock &targetBlock = nextDoc.blocks.at(target);
        int found = -1;
        for (int i = target; i < static_cast<int>(m_entries.size()); ++i) {
            if (m_entries[static_cast<std::size_t>(i)].id == targetBlock.id) {
                found = i;
                break;
            }
        }

        if (found >= 0) {
            if (found != target) {
                // found > target always holds, so destinationChild == target is always valid.
                beginMoveRows(QModelIndex(), found, found, QModelIndex(), target);
                BlockEntry moved = std::move(m_entries[static_cast<std::size_t>(found)]);
                m_entries.erase(m_entries.begin() + found);
                m_entries.insert(m_entries.begin() + target, std::move(moved));
                endMoveRows();
            }

            BlockEntry &existing = m_entries[static_cast<std::size_t>(target)];
            const bool changedContent =
                existing.sourceText != targetBlock.text || existing.gap != targetBlock.gap ||
                existing.rawKind != targetBlock.kind;
            const bool nextDirty = markClean ? false : (existing.dirty || changedContent);
            BlockEntry updated = parseBlockEntry(targetBlock, nextDirty);
            // Preserve UI overlay state on surviving blocks.
            updated.changeKind = existing.changeKind;
            updated.selected = existing.selected;
            updated.selectionStart = existing.selectionStart;
            updated.selectionEnd = existing.selectionEnd;

            const QList<int> changedRoles = diffEntryRoles(existing, updated);
            if (!changedRoles.isEmpty()) {
                existing = std::move(updated);
                const QModelIndex idx = index(target);
                emit dataChanged(idx, idx, changedRoles);
            }
        } else {
            BlockEntry inserted = parseBlockEntry(targetBlock, !markClean);
            beginInsertRows(QModelIndex(), target, target);
            m_entries.insert(m_entries.begin() + target, std::move(inserted));
            endInsertRows();
        }
    }

    // Remove any leftover duplicate entries beyond nextDoc.blocks.size().
    if (static_cast<int>(m_entries.size()) > static_cast<int>(nextDoc.blocks.size())) {
        const int first = static_cast<int>(nextDoc.blocks.size());
        const int last = static_cast<int>(m_entries.size()) - 1;
        beginRemoveRows(QModelIndex(), first, last);
        m_entries.erase(m_entries.begin() + first, m_entries.end());
        endRemoveRows();
    }

    if (count() != previousCount) {
        emit countChanged();
    }
    emit blocksChanged();
}

void MarkdownBlockModel::clear() {
    m_leading.clear();
    if (!m_entries.empty()) {
        beginRemoveRows(QModelIndex(), 0, static_cast<int>(m_entries.size()) - 1);
        m_entries.clear();
        endRemoveRows();
        emit countChanged();
    }
    emit blocksChanged();
}

void MarkdownBlockModel::setChangeKinds(const QHash<QString, QString> &changeKindByBlockId) {
    for (int i = 0; i < static_cast<int>(m_entries.size()); ++i) {
        BlockEntry &entry = m_entries[static_cast<std::size_t>(i)];
        const QString nextKind = changeKindByBlockId.value(entry.id);
        if (entry.changeKind != nextKind) {
            entry.changeKind = nextKind;
            const QModelIndex idx = index(i);
            emit dataChanged(idx, idx, {ChangeKindRole});
        }
    }
}

void MarkdownBlockModel::clearChangeKinds() {
    setChangeKinds({});
}

void MarkdownBlockModel::setSingleSelection(int row, int start, int end) {
    for (int i = 0; i < static_cast<int>(m_entries.size()); ++i) {
        BlockEntry &entry = m_entries[static_cast<std::size_t>(i)];
        const bool nextSelected = (i == row && start >= 0 && end >= 0 && start != end);
        const int nextStart = (i == row) ? start : -1;
        const int nextEnd = (i == row) ? end : -1;
        QList<int> roles;
        if (entry.selected != nextSelected) {
            entry.selected = nextSelected;
            roles.append(SelectedRole);
        }
        if (entry.selectionStart != nextStart) {
            entry.selectionStart = nextStart;
            roles.append(SelectionStartRole);
        }
        if (entry.selectionEnd != nextEnd) {
            entry.selectionEnd = nextEnd;
            roles.append(SelectionEndRole);
        }
        if (!roles.isEmpty()) {
            const QModelIndex idx = index(i);
            emit dataChanged(idx, idx, roles);
        }
    }
}

void MarkdownBlockModel::setMultiSelectionRange(int startRow, int endRow) {
    const int lo = std::min(startRow, endRow);
    const int hi = std::max(startRow, endRow);
    for (int i = 0; i < static_cast<int>(m_entries.size()); ++i) {
        BlockEntry &entry = m_entries[static_cast<std::size_t>(i)];
        const bool nextSelected = (lo >= 0 && i >= lo && i <= hi);
        QList<int> roles;
        if (entry.selected != nextSelected) {
            entry.selected = nextSelected;
            roles.append(SelectedRole);
        }
        if (entry.selectionStart != -1) {
            entry.selectionStart = -1;
            roles.append(SelectionStartRole);
        }
        if (entry.selectionEnd != -1) {
            entry.selectionEnd = -1;
            roles.append(SelectionEndRole);
        }
        if (!roles.isEmpty()) {
            const QModelIndex idx = index(i);
            emit dataChanged(idx, idx, roles);
        }
    }
}

void MarkdownBlockModel::clearSelectionState() {
    setMultiSelectionRange(-1, -1);
}

MarkdownBlockDocument MarkdownBlockModel::toBlockDocument() const {
    MarkdownBlockDocument doc;
    doc.leading = m_leading;
    doc.blocks.reserve(static_cast<qsizetype>(m_entries.size()));
    for (const BlockEntry &entry : m_entries) {
        doc.blocks.append(MarkdownBlock{
            entry.id,
            entry.sourceText,
            entry.gap,
            entry.rawKind,
        });
    }
    return doc;
}

void MarkdownBlockModel::markAllClean() {
    for (int i = 0; i < static_cast<int>(m_entries.size()); ++i) {
        BlockEntry &entry = m_entries[static_cast<std::size_t>(i)];
        if (entry.dirty) {
            entry.dirty = false;
            const QModelIndex idx = index(i);
            emit dataChanged(idx, idx, {DirtyRole});
        }
    }
}

QString MarkdownBlockModel::serialize() const {
    QString out = m_leading;
    for (const BlockEntry &entry : m_entries) {
        out.append(entry.sourceText);
        out.append(entry.gap);
    }
    return out;
}

int MarkdownBlockModel::rowOfBlockId(const QString &blockId) const {
    for (int i = 0; i < static_cast<int>(m_entries.size()); ++i) {
        if (m_entries[static_cast<std::size_t>(i)].id == blockId) {
            return i;
        }
    }
    return -1;
}

QString MarkdownBlockModel::blockIdAt(int row) const {
    if (row < 0 || row >= static_cast<int>(m_entries.size())) {
        return {};
    }
    return m_entries[static_cast<std::size_t>(row)].id;
}

QString MarkdownBlockModel::blockSourceAt(int row) const {
    if (row < 0 || row >= static_cast<int>(m_entries.size())) {
        return {};
    }
    return m_entries[static_cast<std::size_t>(row)].sourceText;
}

QString MarkdownBlockModel::blockKindAt(int row) const {
    if (row < 0 || row >= static_cast<int>(m_entries.size())) {
        return {};
    }
    return m_entries[static_cast<std::size_t>(row)].kind;
}

int MarkdownBlockModel::headingLevelAt(int row) const {
    if (row < 0 || row >= static_cast<int>(m_entries.size())) {
        return 0;
    }
    return m_entries[static_cast<std::size_t>(row)].headingLevel;
}

QString MarkdownBlockModel::listTypeAt(int row) const {
    if (row < 0 || row >= static_cast<int>(m_entries.size())) {
        return {};
    }
    return m_entries[static_cast<std::size_t>(row)].listType;
}

void MarkdownBlockModel::ensureSeparatorGapBefore(int row) {
    if (row <= 0 || row >= static_cast<int>(m_entries.size())) {
        return;
    }
    BlockEntry &prev = m_entries[static_cast<std::size_t>(row - 1)];
    if (prev.gap.isEmpty()) {
        prev.gap = QStringLiteral("\n\n");
        prev.dirty = true;
        const QModelIndex idx = index(row - 1);
        emit dataChanged(idx, idx, {GapRole, DirtyRole});
    }
}

void MarkdownBlockModel::updateEntryFromMarkdown(int row, const QString &markdown, bool preserveGap) {
    BlockEntry &existing = m_entries[static_cast<std::size_t>(row)];
    const MarkdownSplitResult split = splitMarkdownBlocks(markdown);
    MarkdownBlock nextBlock;
    nextBlock.id = existing.id;
    nextBlock.gap = preserveGap ? existing.gap : QStringLiteral("\n\n");
    if (!split.blocks.isEmpty()) {
        nextBlock.text = split.blocks.size() == 1 ? split.blocks.first().text : markdown;
        nextBlock.kind = split.blocks.first().kind;
    } else {
        nextBlock.text = markdown;
        nextBlock.kind = MarkdownBlockKind::Paragraph;
    }

    BlockEntry updated = parseBlockEntry(nextBlock, true);
    updated.changeKind = existing.changeKind;
    updated.selected = existing.selected;
    updated.selectionStart = existing.selectionStart;
    updated.selectionEnd = existing.selectionEnd;

    const QList<int> roles = diffEntryRoles(existing, updated);
    existing = std::move(updated);
    if (!roles.isEmpty()) {
        const QModelIndex idx = index(row);
        emit dataChanged(idx, idx, roles);
    }
}

void MarkdownBlockModel::updateBlockSource(int row, const QString &markdown) {
    if (m_readOnly || row < 0 || row >= static_cast<int>(m_entries.size())) {
        return;
    }
    BlockEntry &existing = m_entries[static_cast<std::size_t>(row)];
    if (existing.sourceText == markdown) {
        return;
    }
    const QString blockId = existing.id;
    notifyBeforeMutation(QStringLiteral("edit:%1").arg(blockId));
    updateEntryFromMarkdown(row, markdown, true);
    emit blocksChanged();
    notifyAfterMutation(blockId);
}

QString MarkdownBlockModel::splitBlock(
    int row,
    const QString &beforeMarkdown,
    const QString &afterMarkdown) {
    if (m_readOnly || row < 0 || row >= static_cast<int>(m_entries.size())) {
        return {};
    }
    notifyBeforeMutation({});

    const QString originalGap = m_entries[static_cast<std::size_t>(row)].gap;
    updateEntryFromMarkdown(row, beforeMarkdown, false);
    if (m_entries[static_cast<std::size_t>(row)].gap.isEmpty()) {
        m_entries[static_cast<std::size_t>(row)].gap = QStringLiteral("\n\n");
        const QModelIndex idx = index(row);
        emit dataChanged(idx, idx, {GapRole});
    }

    const QString createdId = nextId();
    const MarkdownSplitResult split = splitMarkdownBlocks(afterMarkdown);
    MarkdownBlock created;
    created.id = createdId;
    created.text = split.blocks.size() == 1 ? split.blocks.first().text : afterMarkdown;
    created.kind = split.blocks.isEmpty() ? MarkdownBlockKind::Paragraph : split.blocks.first().kind;
    created.gap = originalGap;

    const int insertRow = row + 1;
    beginInsertRows(QModelIndex(), insertRow, insertRow);
    m_entries.insert(m_entries.begin() + insertRow, parseBlockEntry(created, true));
    endInsertRows();

    emit countChanged();
    emit blocksChanged();
    notifyAfterMutation(createdId);
    return createdId;
}

bool MarkdownBlockModel::mergeWithPrevious(int row) {
    if (m_readOnly || row <= 0 || row >= static_cast<int>(m_entries.size())) {
        return false;
    }
    const BlockEntry &prev = m_entries[static_cast<std::size_t>(row - 1)];
    const BlockEntry &curr = m_entries[static_cast<std::size_t>(row)];
    if (prev.rawPreserved || curr.rawPreserved || prev.kind == QLatin1StringView("rule") ||
        prev.kind == QLatin1StringView("embed") || prev.kind == QLatin1StringView("table") ||
        prev.kind == QLatin1StringView("fence")) {
        return false;
    }

    notifyBeforeMutation({});

    const QString prevId = prev.id;
    const QString mergedGap = curr.gap;
    const QString currText = stripBlockPrefixes(curr);
    QString mergedSource = prev.sourceText;
    if (!currText.isEmpty()) {
        if (!mergedSource.isEmpty() && prev.rawKind == MarkdownBlockKind::List &&
            curr.rawKind == MarkdownBlockKind::List) {
            mergedSource.append(QLatin1Char('\n'));
            mergedSource.append(curr.sourceText);
        } else {
            mergedSource.append(currText);
        }
    }

    updateEntryFromMarkdown(row - 1, mergedSource, true);
    if (m_entries[static_cast<std::size_t>(row - 1)].gap != mergedGap) {
        m_entries[static_cast<std::size_t>(row - 1)].gap = mergedGap;
        const QModelIndex idx = index(row - 1);
        emit dataChanged(idx, idx, {GapRole});
    }

    beginRemoveRows(QModelIndex(), row, row);
    m_entries.erase(m_entries.begin() + row);
    endRemoveRows();

    emit countChanged();
    emit blocksChanged();
    notifyAfterMutation(prevId);
    return true;
}

QString MarkdownBlockModel::insertBlockAt(int row, const QString &markdown) {
    if (m_readOnly) {
        return {};
    }
    const int clamped = std::clamp(row, 0, static_cast<int>(m_entries.size()));
    notifyBeforeMutation({});

    const QString createdId = nextId();
    const MarkdownSplitResult split = splitMarkdownBlocks(markdown);
    MarkdownBlock created;
    created.id = createdId;
    created.text = split.blocks.size() == 1 ? split.blocks.first().text : markdown;
    created.kind = split.blocks.isEmpty() ? MarkdownBlockKind::Paragraph : split.blocks.first().kind;
    const bool hasNext = clamped < static_cast<int>(m_entries.size());
    created.gap = hasNext ? QStringLiteral("\n\n") : QStringLiteral("\n");

    beginInsertRows(QModelIndex(), clamped, clamped);
    m_entries.insert(m_entries.begin() + clamped, parseBlockEntry(created, true));
    endInsertRows();

    ensureSeparatorGapBefore(clamped);

    emit countChanged();
    emit blocksChanged();
    notifyAfterMutation(createdId);
    return createdId;
}

void MarkdownBlockModel::removeBlockRange(int firstRow, int lastRow) {
    if (m_readOnly || m_entries.empty()) {
        return;
    }
    const int lo = std::clamp(std::min(firstRow, lastRow), 0, static_cast<int>(m_entries.size()) - 1);
    const int hi = std::clamp(std::max(firstRow, lastRow), 0, static_cast<int>(m_entries.size()) - 1);
    notifyBeforeMutation({});

    beginRemoveRows(QModelIndex(), lo, hi);
    m_entries.erase(m_entries.begin() + lo, m_entries.begin() + hi + 1);
    endRemoveRows();

    QString nextActive;
    if (!m_entries.empty()) {
        const int nextRow = std::min(lo, static_cast<int>(m_entries.size()) - 1);
        nextActive = m_entries[static_cast<std::size_t>(nextRow)].id;
    }

    emit countChanged();
    emit blocksChanged();
    notifyAfterMutation(nextActive);
}

void MarkdownBlockModel::replaceBlocksById(
    const QStringList &blockIds,
    const QString &replacementMarkdown) {
    if (m_readOnly || blockIds.isEmpty() || m_entries.empty()) {
        return;
    }
    int firstRow = -1;
    int lastRow = -1;
    for (const QString &id : blockIds) {
        const int r = rowOfBlockId(id);
        if (r >= 0) {
            if (firstRow < 0 || r < firstRow) {
                firstRow = r;
            }
            if (r > lastRow) {
                lastRow = r;
            }
        }
    }
    if (firstRow < 0) {
        return;
    }

    notifyBeforeMutation({});

    const QString trailingGap = m_entries[static_cast<std::size_t>(lastRow)].gap;
    QVector<MarkdownBlock> previousSlice;
    previousSlice.reserve(lastRow - firstRow + 1);
    for (int r = firstRow; r <= lastRow; ++r) {
        const BlockEntry &e = m_entries[static_cast<std::size_t>(r)];
        previousSlice.append(MarkdownBlock{e.id, e.sourceText, e.gap, e.rawKind});
    }

    const MarkdownSplitResult split = splitMarkdownBlocks(replacementMarkdown);
    QVector<MarkdownBlock> replacements =
        identifyBlocks(previousSlice, split.blocks, [this]() { return nextId(); });
    if (!replacements.isEmpty()) {
        replacements.last().gap = trailingGap;
    }

    MarkdownBlockDocument nextDoc = toBlockDocument();
    nextDoc.blocks.remove(firstRow, lastRow - firstRow + 1);
    for (qsizetype i = 0; i < replacements.size(); ++i) {
        nextDoc.blocks.insert(firstRow + i, replacements.at(i));
    }

    reconcile(nextDoc, false);
    const QString activeId = !replacements.isEmpty()
                                 ? replacements.first().id
                                 : (firstRow < count() ? blockIdAt(firstRow) : QString());
    notifyAfterMutation(activeId);
}

void MarkdownBlockModel::setBlockKind(int row, const QString &kind, int headingLevel) {
    if (m_readOnly || row < 0 || row >= static_cast<int>(m_entries.size())) {
        return;
    }
    const BlockEntry &entry = m_entries[static_cast<std::size_t>(row)];
    const QString inner = stripBlockPrefixes(entry);
    QString nextSource;

    if (kind == QLatin1StringView("paragraph")) {
        nextSource = inner;
    } else if (kind == QLatin1StringView("heading")) {
        const int level = std::clamp(headingLevel > 0 ? headingLevel : 1, 1, 6);
        QString oneLine = inner;
        oneLine.replace(QLatin1Char('\n'), QLatin1Char(' '));
        nextSource = QString(level, QLatin1Char('#')) + QLatin1Char(' ') + oneLine.trimmed();
    } else if (kind == QLatin1StringView("quote")) {
        const QStringList lines = inner.split(QLatin1Char('\n'));
        QStringList quoted;
        quoted.reserve(lines.size());
        for (const QString &line : lines) {
            quoted.append(line.isEmpty() ? QStringLiteral(">") : QStringLiteral("> %1").arg(line));
        }
        nextSource = quoted.join(QLatin1Char('\n'));
    } else if (kind == QLatin1StringView("list")) {
        const QStringList lines = inner.split(QLatin1Char('\n'));
        QStringList items;
        items.reserve(lines.size());
        for (const QString &line : lines) {
            items.append(QStringLiteral("- %1").arg(line));
        }
        nextSource = items.join(QLatin1Char('\n'));
    } else if (kind == QLatin1StringView("fence")) {
        nextSource = formatCodeBlockMarkdown(entry.codeLanguage, inner, entry.fenceMarker);
    } else if (kind == QLatin1StringView("rule")) {
        nextSource = QStringLiteral("---");
    } else if (kind == QLatin1StringView("table")) {
        if (entry.rawKind == MarkdownBlockKind::Table) {
            return;
        }
        nextSource = QStringLiteral("| Column 1 | Column 2 |\n| --- | --- |\n| %1 |  |")
                         .arg(escapeTableCell(inner));
    } else {
        return;
    }

    const QString blockId = entry.id;
    notifyBeforeMutation({});
    updateEntryFromMarkdown(row, nextSource, true);
    emit blocksChanged();
    notifyAfterMutation(blockId);
}

void MarkdownBlockModel::toggleListType(int row, const QString &listType) {
    if (m_readOnly || row < 0 || row >= static_cast<int>(m_entries.size())) {
        return;
    }
    const BlockEntry &entry = m_entries[static_cast<std::size_t>(row)];
    if (entry.rawKind == MarkdownBlockKind::List && entry.listType == listType) {
        setBlockKind(row, QStringLiteral("paragraph"), 0);
        return;
    }

    static const QRegularExpression kListLine(
        QStringLiteral(R"(^([ \t]*)(?:[-*+]|\d{1,9}[.)])(?:[ \t]+\[([ xX])\])?[ \t]?(.*)$)"));

    const QStringList rawLines = entry.sourceText.split(QLatin1Char('\n'));
    QStringList outLines;
    outLines.reserve(rawLines.size());
    int number = 1;
    for (const QString &rawLine : rawLines) {
        QString indent;
        QString content;
        bool wasChecked = false;
        if (entry.rawKind == MarkdownBlockKind::List) {
            const auto m = kListLine.match(rawLine);
            if (m.hasMatch()) {
                indent = m.captured(1);
                wasChecked = (m.captured(2).compare(QLatin1StringView("x"), Qt::CaseInsensitive) == 0);
                content = m.captured(3);
            } else {
                content = rawLine;
            }
        } else {
            content = stripBlockPrefixFromLine(rawLine, entry.rawKind);
        }

        if (listType == QLatin1StringView("numbered")) {
            outLines.append(QStringLiteral("%1%2. %3").arg(indent, QString::number(number++), content));
        } else if (listType == QLatin1StringView("check")) {
            outLines.append(QStringLiteral("%1- [%2] %3")
                                .arg(indent, wasChecked ? QStringLiteral("x") : QStringLiteral(" "), content));
        } else {
            outLines.append(QStringLiteral("%1- %2").arg(indent, content));
        }
    }

    const QString blockId = entry.id;
    notifyBeforeMutation({});
    updateEntryFromMarkdown(row, outLines.join(QLatin1Char('\n')), true);
    emit blocksChanged();
    notifyAfterMutation(blockId);
}

void MarkdownBlockModel::indentListBlock(int row, int delta) {
    if (m_readOnly || row < 0 || row >= static_cast<int>(m_entries.size()) || delta == 0) {
        return;
    }
    const BlockEntry &entry = m_entries[static_cast<std::size_t>(row)];
    if (entry.rawKind != MarkdownBlockKind::List) {
        return;
    }

    const QStringList lines = entry.sourceText.split(QLatin1Char('\n'));
    QStringList updated;
    updated.reserve(lines.size());
    bool changed = false;
    for (const QString &line : lines) {
        if (delta > 0) {
            updated.append(QString(static_cast<qsizetype>(delta) * 2, QLatin1Char(' ')) + line);
            changed = true;
        } else {
            const int removeMax = (-delta) * 2;
            int removed = 0;
            while (removed < removeMax && removed < line.size() &&
                   line.at(removed) == QLatin1Char(' ')) {
                ++removed;
            }
            if (removed == 0 && !line.isEmpty() && line.at(0) == QLatin1Char('\t')) {
                removed = 1;
            }
            if (removed > 0) {
                changed = true;
            }
            updated.append(line.mid(removed));
        }
    }
    if (!changed) {
        return;
    }

    const QString blockId = entry.id;
    notifyBeforeMutation({});
    updateEntryFromMarkdown(row, updated.join(QLatin1Char('\n')), true);
    emit blocksChanged();
    notifyAfterMutation(blockId);
}

void MarkdownBlockModel::toggleTaskItem(int row, int itemIndex) {
    if (m_readOnly || row < 0 || row >= static_cast<int>(m_entries.size()) || itemIndex < 0) {
        return;
    }
    const BlockEntry &entry = m_entries[static_cast<std::size_t>(row)];
    if (entry.rawKind != MarkdownBlockKind::List) {
        return;
    }

    static const QRegularExpression kTaskLine(
        QStringLiteral(R"(^([ \t]*(?:[-*+]|\d{1,9}[.)])[ \t]+\[)([ xX])(\](?:[ \t].*)?)$)"));
    QStringList lines = entry.sourceText.split(QLatin1Char('\n'));
    int seen = 0;
    bool changed = false;
    for (QString &line : lines) {
        const auto m = kTaskLine.match(line);
        if (m.hasMatch()) {
            if (seen == itemIndex) {
                const bool checked = (m.captured(2) != QLatin1StringView(" "));
                line = m.captured(1) + (checked ? QStringLiteral(" ") : QStringLiteral("x")) +
                       m.captured(3);
                changed = true;
                break;
            }
            ++seen;
        }
    }
    if (!changed) {
        return;
    }

    const QString blockId = entry.id;
    notifyBeforeMutation({});
    updateEntryFromMarkdown(row, lines.join(QLatin1Char('\n')), true);
    emit blocksChanged();
    notifyAfterMutation(blockId);
}

QString MarkdownBlockModel::insertEmbedAt(
    int row,
    const QString &src,
    const QString &alt,
    const QString &title) {
    return insertBlockAt(row, formatEmbedMarkdown(src, alt, title));
}

QString MarkdownBlockModel::insertTableAt(int row, int rows, int cols) {
    const int safeRows = std::max(2, rows);
    const int safeCols = std::max(1, cols);
    std::vector<std::vector<QString>> table(
        static_cast<std::size_t>(safeRows),
        std::vector<QString>(static_cast<std::size_t>(safeCols)));
    for (int c = 0; c < safeCols; ++c) {
        table[0][static_cast<std::size_t>(c)] = QStringLiteral("Header %1").arg(c + 1);
    }
    return insertBlockAt(row, serializeTableRows(table));
}

int MarkdownBlockModel::tableRowCount(int row) const {
    if (row < 0 || row >= static_cast<int>(m_entries.size())) {
        return 0;
    }
    return static_cast<int>(m_entries[static_cast<std::size_t>(row)].tableRows.size());
}

int MarkdownBlockModel::tableColumnCount(int row) const {
    if (row < 0 || row >= static_cast<int>(m_entries.size())) {
        return 0;
    }
    const auto &rows = m_entries[static_cast<std::size_t>(row)].tableRows;
    return rows.empty() ? 0 : static_cast<int>(rows.front().size());
}

QString MarkdownBlockModel::tableCell(int row, int r, int c) const {
    if (row < 0 || row >= static_cast<int>(m_entries.size())) {
        return {};
    }
    const auto &rows = m_entries[static_cast<std::size_t>(row)].tableRows;
    if (r < 0 || r >= static_cast<int>(rows.size())) {
        return {};
    }
    const auto &cols = rows[static_cast<std::size_t>(r)];
    if (c < 0 || c >= static_cast<int>(cols.size())) {
        return {};
    }
    return cols[static_cast<std::size_t>(c)];
}

void MarkdownBlockModel::rebuildTableSource(int row) {
    BlockEntry &entry = m_entries[static_cast<std::size_t>(row)];
    entry.sourceText = serializeTableRows(entry.tableRows);
    entry.dirty = true;
    const QModelIndex idx = index(row);
    emit dataChanged(
        idx,
        idx,
        {SourceTextRole, DirtyRole, TableRowCountRole, TableColumnCountRole});
}

void MarkdownBlockModel::setTableCell(int row, int r, int c, const QString &text) {
    if (m_readOnly || row < 0 || row >= static_cast<int>(m_entries.size())) {
        return;
    }
    BlockEntry &entry = m_entries[static_cast<std::size_t>(row)];
    if (r < 0 || r >= static_cast<int>(entry.tableRows.size())) {
        return;
    }
    auto &cols = entry.tableRows[static_cast<std::size_t>(r)];
    if (c < 0 || c >= static_cast<int>(cols.size())) {
        return;
    }
    if (cols[static_cast<std::size_t>(c)] == text) {
        return;
    }
    const QString blockId = entry.id;
    notifyBeforeMutation(QStringLiteral("table:%1:%2:%3").arg(blockId).arg(r).arg(c));
    cols[static_cast<std::size_t>(c)] = text;
    rebuildTableSource(row);
    emit blocksChanged();
    notifyAfterMutation(blockId);
}

void MarkdownBlockModel::addTableRow(int row) {
    if (m_readOnly || row < 0 || row >= static_cast<int>(m_entries.size())) {
        return;
    }
    BlockEntry &entry = m_entries[static_cast<std::size_t>(row)];
    if (entry.tableRows.empty()) {
        return;
    }
    const QString blockId = entry.id;
    notifyBeforeMutation({});
    const std::size_t cols = entry.tableRows.front().size();
    entry.tableRows.emplace_back(cols);
    rebuildTableSource(row);
    emit blocksChanged();
    notifyAfterMutation(blockId);
}

void MarkdownBlockModel::removeTableRow(int row, int r) {
    if (m_readOnly || row < 0 || row >= static_cast<int>(m_entries.size())) {
        return;
    }
    BlockEntry &entry = m_entries[static_cast<std::size_t>(row)];
    // Keep at least the header row.
    if (entry.tableRows.size() <= 1 || r < 0 || r >= static_cast<int>(entry.tableRows.size())) {
        return;
    }
    const QString blockId = entry.id;
    notifyBeforeMutation({});
    entry.tableRows.erase(entry.tableRows.begin() + r);
    rebuildTableSource(row);
    emit blocksChanged();
    notifyAfterMutation(blockId);
}

void MarkdownBlockModel::addTableColumn(int row) {
    if (m_readOnly || row < 0 || row >= static_cast<int>(m_entries.size())) {
        return;
    }
    BlockEntry &entry = m_entries[static_cast<std::size_t>(row)];
    if (entry.tableRows.empty()) {
        return;
    }
    const QString blockId = entry.id;
    notifyBeforeMutation({});
    for (auto &tableRow : entry.tableRows) {
        tableRow.emplace_back();
    }
    rebuildTableSource(row);
    emit blocksChanged();
    notifyAfterMutation(blockId);
}

void MarkdownBlockModel::removeTableColumn(int row, int c) {
    if (m_readOnly || row < 0 || row >= static_cast<int>(m_entries.size())) {
        return;
    }
    BlockEntry &entry = m_entries[static_cast<std::size_t>(row)];
    if (entry.tableRows.empty() || entry.tableRows.front().size() <= 1 ||
        c < 0 || c >= static_cast<int>(entry.tableRows.front().size())) {
        return;
    }
    const QString blockId = entry.id;
    notifyBeforeMutation({});
    for (auto &tableRow : entry.tableRows) {
        if (c < static_cast<int>(tableRow.size())) {
            tableRow.erase(tableRow.begin() + c);
        }
    }
    rebuildTableSource(row);
    emit blocksChanged();
    notifyAfterMutation(blockId);
}

QString MarkdownBlockModel::insertRuleAt(int row) {
    return insertBlockAt(row, QStringLiteral("---"));
}

void MarkdownBlockModel::setCodeBlock(int row, const QString &language, const QString &code) {
    if (m_readOnly || row < 0 || row >= static_cast<int>(m_entries.size())) {
        return;
    }
    const BlockEntry &entry = m_entries[static_cast<std::size_t>(row)];
    const QString nextSource = formatCodeBlockMarkdown(language, code, entry.fenceMarker);
    if (entry.sourceText == nextSource) {
        return;
    }
    const QString blockId = entry.id;
    notifyBeforeMutation(QStringLiteral("code:%1").arg(blockId));
    updateEntryFromMarkdown(row, nextSource, true);
    emit blocksChanged();
    notifyAfterMutation(blockId);
}

}  // namespace nt::document_editor
