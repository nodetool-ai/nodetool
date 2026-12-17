#include "core/MarkdownBlocks.h"

#include <QHash>
#include <QRegularExpression>
#include <QSet>
#include <algorithm>
#include <cstdint>
#include <deque>
#include <utility>
#include <vector>

namespace nt::document_editor {

namespace {

constexpr double kSimilarThreshold = 0.5;
constexpr int64_t kLcsCellLimit = 4'000'000;

bool isJsSpace(QChar c) noexcept {
    const ushort u = c.unicode();
    if (u == 0x20 || (u >= 0x09 && u <= 0x0D) || u == 0xA0 || u == 0xFEFF) {
        return true;
    }
    return u >= 0x1680 && c.isSpace();
}

QString jsTrim(const QString& text) {
    qsizetype start = 0;
    qsizetype end = text.size();
    while (start < end && isJsSpace(text.at(start))) {
        ++start;
    }
    while (end > start && isJsSpace(text.at(end - 1))) {
        --end;
    }
    return text.mid(start, end - start);
}

bool isAsciiAlpha(QChar c) noexcept {
    const ushort u = c.unicode();
    return (u >= 'a' && u <= 'z') || (u >= 'A' && u <= 'Z');
}

bool isAsciiDigit(QChar c) noexcept {
    const ushort u = c.unicode();
    return u >= '0' && u <= '9';
}

bool isAsciiTagChar(QChar c) noexcept {
    return isAsciiAlpha(c) || isAsciiDigit(c) || c == QLatin1Char('-');
}

// Skip up to 3 leading ASCII spaces.
qsizetype skipUpToThreeSpaces(QStringView line) noexcept {
    qsizetype i = 0;
    const qsizetype limit = std::min<qsizetype>(3, line.size());
    while (i < limit && line.at(i) == QLatin1Char(' ')) {
        ++i;
    }
    return i;
}

// Matches (?:[ \t]|\r?\n|$) at position `pos` of `line`.
bool isSpaceTabEolOrEnd(QStringView line, qsizetype pos) noexcept {
    const qsizetype len = line.size();
    if (pos >= len) {
        return true;
    }
    const QChar c = line.at(pos);
    if (c == QLatin1Char(' ') || c == QLatin1Char('\t') || c == QLatin1Char('\n')) {
        return true;
    }
    if (c == QLatin1Char('\r') && pos + 1 < len && line.at(pos + 1) == QLatin1Char('\n')) {
        return true;
    }
    return false;
}

// Matches [ \t]*\r?\n?$ from `pos` to end of `line`.
bool isTrailingHorizontalSpaceAndOptionalEol(QStringView line, qsizetype pos) noexcept {
    const qsizetype len = line.size();
    while (pos < len && (line.at(pos) == QLatin1Char(' ') || line.at(pos) == QLatin1Char('\t'))) {
        ++pos;
    }
    if (pos < len && line.at(pos) == QLatin1Char('\r')) {
        ++pos;
    }
    if (pos < len && line.at(pos) == QLatin1Char('\n')) {
        ++pos;
    }
    return pos == len;
}

// Matches BLANK = /^[ \t]*\r?\n?$/.
bool isBlank(QStringView line) noexcept {
    return isTrailingHorizontalSpaceAndOptionalEol(line, 0);
}

// Matches FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/.
// Returns the opening fence run (e.g. "```" or "~~~~") or empty string.
QString matchFenceOpen(QStringView line) {
    qsizetype i = skipUpToThreeSpaces(line);
    if (i >= line.size()) {
        return {};
    }
    const QChar marker = line.at(i);
    if (marker != QLatin1Char('`') && marker != QLatin1Char('~')) {
        return {};
    }
    const qsizetype start = i;
    while (i < line.size() && line.at(i) == marker) {
        ++i;
    }
    if (i - start < 3) {
        return {};
    }
    return line.sliced(start, i - start).toString();
}

// Matches closesFence(line, open).
bool closesFence(QStringView line, QStringView open) noexcept {
    if (open.isEmpty()) {
        return false;
    }
    qsizetype i = skipUpToThreeSpaces(line);
    const QChar marker = open.at(0);
    if (i >= line.size() || line.at(i) != marker) {
        return false;
    }
    const qsizetype start = i;
    while (i < line.size() && line.at(i) == marker) {
        ++i;
    }
    const qsizetype count = i - start;
    if (count < 3 || count < open.size()) {
        return false;
    }
    return isTrailingHorizontalSpaceAndOptionalEol(line, i);
}

// Matches ATX_HEADING = /^ {0,3}#{1,6}(?:[ \t]|\r?\n|$)/.
bool isAtxHeading(QStringView line) noexcept {
    qsizetype i = skipUpToThreeSpaces(line);
    const qsizetype start = i;
    while (i < line.size() && line.at(i) == QLatin1Char('#')) {
        ++i;
    }
    const qsizetype count = i - start;
    if (count < 1 || count > 6) {
        return false;
    }
    return isSpaceTabEolOrEnd(line, i);
}

// Matches RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*\r?\n?$/.
bool isRule(QStringView line) noexcept {
    qsizetype i = skipUpToThreeSpaces(line);
    if (i >= line.size()) {
        return false;
    }
    const QChar ch = line.at(i);
    if (ch != QLatin1Char('-') && ch != QLatin1Char('*') && ch != QLatin1Char('_')) {
        return false;
    }
    qsizetype count = 1;
    ++i;
    while (i < line.size()) {
        const QChar cur = line.at(i);
        if (cur == ch) {
            ++count;
            ++i;
        } else if (cur == QLatin1Char(' ') || cur == QLatin1Char('\t')) {
            ++i;
        } else {
            break;
        }
    }
    if (count < 3) {
        return false;
    }
    if (i < line.size() && line.at(i) == QLatin1Char('\r')) {
        ++i;
    }
    if (i < line.size() && line.at(i) == QLatin1Char('\n')) {
        ++i;
    }
    return i == line.size();
}

// Matches LIST_ITEM = /^ {0,3}(?:[-*+]|\d{1,9}[.)])(?:[ \t]|\r?\n|$)/.
bool isListItem(QStringView line) noexcept {
    qsizetype i = skipUpToThreeSpaces(line);
    if (i >= line.size()) {
        return false;
    }
    const QChar c = line.at(i);
    if (c == QLatin1Char('-') || c == QLatin1Char('*') || c == QLatin1Char('+')) {
        ++i;
    } else if (isAsciiDigit(c)) {
        const qsizetype start = i;
        while (i < line.size() && isAsciiDigit(line.at(i)) && (i - start) < 9) {
            ++i;
        }
        if (i >= line.size() || (line.at(i) != QLatin1Char('.') && line.at(i) != QLatin1Char(')'))) {
            return false;
        }
        ++i;
    } else {
        return false;
    }
    return isSpaceTabEolOrEnd(line, i);
}

// Matches INDENTED = /^(?: {4}|\t)/.
bool isIndented(QStringView line) noexcept {
    if (line.isEmpty()) {
        return false;
    }
    if (line.at(0) == QLatin1Char('\t')) {
        return true;
    }
    return line.size() >= 4
        && line.at(0) == QLatin1Char(' ')
        && line.at(1) == QLatin1Char(' ')
        && line.at(2) == QLatin1Char(' ')
        && line.at(3) == QLatin1Char(' ');
}

// Matches CONTINUATION = /^(?: {2,}|\t)/.
bool isContinuation(QStringView line) noexcept {
    if (line.isEmpty()) {
        return false;
    }
    if (line.at(0) == QLatin1Char('\t')) {
        return true;
    }
    return line.size() >= 2
        && line.at(0) == QLatin1Char(' ')
        && line.at(1) == QLatin1Char(' ');
}

const QSet<QString>& htmlBlockTags() {
    static const QSet<QString> kTags = {
        QStringLiteral("address"),    QStringLiteral("article"),    QStringLiteral("aside"),
        QStringLiteral("base"),       QStringLiteral("basefont"),   QStringLiteral("blockquote"),
        QStringLiteral("body"),       QStringLiteral("caption"),    QStringLiteral("center"),
        QStringLiteral("col"),        QStringLiteral("colgroup"),   QStringLiteral("dd"),
        QStringLiteral("details"),    QStringLiteral("dialog"),     QStringLiteral("dir"),
        QStringLiteral("div"),        QStringLiteral("dl"),         QStringLiteral("dt"),
        QStringLiteral("fieldset"),   QStringLiteral("figcaption"), QStringLiteral("figure"),
        QStringLiteral("footer"),     QStringLiteral("form"),       QStringLiteral("frame"),
        QStringLiteral("frameset"),   QStringLiteral("h1"),         QStringLiteral("h2"),
        QStringLiteral("h3"),         QStringLiteral("h4"),         QStringLiteral("h5"),
        QStringLiteral("h6"),         QStringLiteral("head"),       QStringLiteral("header"),
        QStringLiteral("hr"),         QStringLiteral("html"),       QStringLiteral("iframe"),
        QStringLiteral("legend"),     QStringLiteral("li"),         QStringLiteral("link"),
        QStringLiteral("main"),       QStringLiteral("menu"),       QStringLiteral("menuitem"),
        QStringLiteral("nav"),        QStringLiteral("noframes"),   QStringLiteral("ol"),
        QStringLiteral("optgroup"),   QStringLiteral("option"),     QStringLiteral("p"),
        QStringLiteral("param"),      QStringLiteral("pre"),        QStringLiteral("script"),
        QStringLiteral("search"),     QStringLiteral("section"),    QStringLiteral("style"),
        QStringLiteral("summary"),    QStringLiteral("table"),      QStringLiteral("tbody"),
        QStringLiteral("td"),         QStringLiteral("textarea"),   QStringLiteral("tfoot"),
        QStringLiteral("th"),         QStringLiteral("thead"),      QStringLiteral("title"),
        QStringLiteral("tr"),         QStringLiteral("track"),      QStringLiteral("ul"),
    };
    return kTags;
}

// Matches HTML_LONE_TAG =
// /^ {0,3}<(?:\/[a-zA-Z][a-zA-Z0-9-]*[ \t]*|[a-zA-Z][a-zA-Z0-9-]*(?:[ \t][^<>]*)?\/?)>[ \t]*\r?\n?$/
// strictly in linear time (no regex backtracking).
bool isHtmlLoneTag(QStringView line) noexcept {
    qsizetype i = skipUpToThreeSpaces(line);
    const qsizetype len = line.size();
    if (i >= len || line.at(i) != QLatin1Char('<')) {
        return false;
    }
    ++i;
    if (i >= len) {
        return false;
    }
    if (line.at(i) == QLatin1Char('/')) {
        ++i;
        if (i >= len || !isAsciiAlpha(line.at(i))) {
            return false;
        }
        ++i;
        while (i < len && isAsciiTagChar(line.at(i))) {
            ++i;
        }
        while (i < len && (line.at(i) == QLatin1Char(' ') || line.at(i) == QLatin1Char('\t'))) {
            ++i;
        }
    } else {
        if (!isAsciiAlpha(line.at(i))) {
            return false;
        }
        ++i;
        while (i < len && isAsciiTagChar(line.at(i))) {
            ++i;
        }
        if (i < len && (line.at(i) == QLatin1Char(' ') || line.at(i) == QLatin1Char('\t'))) {
            ++i;
            while (i < len && line.at(i) != QLatin1Char('<') && line.at(i) != QLatin1Char('>')) {
                ++i;
            }
        } else if (i < len && line.at(i) == QLatin1Char('/')) {
            ++i;
        }
    }
    if (i >= len || line.at(i) != QLatin1Char('>')) {
        return false;
    }
    ++i;
    return isTrailingHorizontalSpaceAndOptionalEol(line, i);
}

bool startsHtmlBlock(QStringView line) {
    const qsizetype lead = skipUpToThreeSpaces(line);
    const qsizetype len = line.size();
    if (lead >= len || line.at(lead) != QLatin1Char('<')) {
        return false;
    }
    // HTML_DECLARATION = /^ {0,3}<(?:[!?])/
    if (lead + 1 < len && (line.at(lead + 1) == QLatin1Char('!') || line.at(lead + 1) == QLatin1Char('?'))) {
        return true;
    }
    // HTML_TAG_NAME = /^ {0,3}<\/?([a-zA-Z][a-zA-Z0-9-]*)(?:[ \t/>]|\r?\n|$)/
    qsizetype i = lead + 1;
    if (i < len && line.at(i) == QLatin1Char('/')) {
        ++i;
    }
    if (i < len && isAsciiAlpha(line.at(i))) {
        const qsizetype nameStart = i;
        ++i;
        while (i < len && isAsciiTagChar(line.at(i))) {
            ++i;
        }
        const bool validTerminator = isSpaceTabEolOrEnd(line, i)
            || (i < len && (line.at(i) == QLatin1Char('/') || line.at(i) == QLatin1Char('>')));
        if (validTerminator) {
            const QString tagName = line.sliced(nameStart, i - nameStart).toString().toLower();
            if (htmlBlockTags().contains(tagName)) {
                return true;
            }
        }
    }
    return isHtmlLoneTag(line);
}

// Matches /^ {0,3}<!--/.
bool startsHtmlComment(QStringView line) noexcept {
    const qsizetype i = skipUpToThreeSpaces(line);
    return line.sliced(i).startsWith(u"<!--");
}

// Matches YAML_START = /^(?:#|-[ \t]|[^\s:#-][^:]*:(?:[ \t]|\r?\n|$)|["'][^"']*["'][ \t]*:)/.
bool isYamlStart(QStringView line) noexcept {
    if (line.isEmpty()) {
        return false;
    }
    const qsizetype len = line.size();
    const QChar first = line.at(0);
    if (first == QLatin1Char('#')) {
        return true;
    }
    if (first == QLatin1Char('-') && len >= 2
        && (line.at(1) == QLatin1Char(' ') || line.at(1) == QLatin1Char('\t'))) {
        return true;
    }
    // Branch 3: [^\s:#-][^:]*:(?:[ \t]|\r?\n|$)
    if (!isJsSpace(first) && first != QLatin1Char(':') && first != QLatin1Char('#') && first != QLatin1Char('-')) {
        qsizetype colon = 1;
        while (colon < len && line.at(colon) != QLatin1Char(':')) {
            ++colon;
        }
        if (colon < len && isSpaceTabEolOrEnd(line, colon + 1)) {
            return true;
        }
    }
    // Branch 4: ["'][^"']*["'][ \t]*:
    if (first == QLatin1Char('"') || first == QLatin1Char('\'')) {
        qsizetype i = 1;
        while (i < len && line.at(i) != QLatin1Char('"') && line.at(i) != QLatin1Char('\'')) {
            ++i;
        }
        if (i < len) {
            ++i;
            while (i < len && (line.at(i) == QLatin1Char(' ') || line.at(i) == QLatin1Char('\t'))) {
                ++i;
            }
            if (i < len && line.at(i) == QLatin1Char(':')) {
                return true;
            }
        }
    }
    return false;
}

// Matches /^---[ \t]*\r?\n$/.
bool isFrontMatterOpen(QStringView line) noexcept {
    if (!line.startsWith(u"---")) {
        return false;
    }
    qsizetype i = 3;
    const qsizetype len = line.size();
    while (i < len && (line.at(i) == QLatin1Char(' ') || line.at(i) == QLatin1Char('\t'))) {
        ++i;
    }
    if (i < len && line.at(i) == QLatin1Char('\r')) {
        ++i;
    }
    return i < len && line.at(i) == QLatin1Char('\n') && (i + 1 == len);
}

// Matches /^(?:---|\.\.\.)[ \t]*\r?\n?$/.
bool isFrontMatterClose(QStringView line) noexcept {
    if (!line.startsWith(u"---") && !line.startsWith(u"...")) {
        return false;
    }
    return isTrailingHorizontalSpaceAndOptionalEol(line, 3);
}

// Matches DEFINITION = /^ {0,3}\[[^\]]+\]:[ \t]*\S/.
bool isDefinition(QStringView line) noexcept {
    qsizetype i = skipUpToThreeSpaces(line);
    const qsizetype len = line.size();
    if (i >= len || line.at(i) != QLatin1Char('[')) {
        return false;
    }
    ++i;
    const qsizetype labelStart = i;
    while (i < len && line.at(i) != QLatin1Char(']')) {
        ++i;
    }
    if (i == labelStart || i >= len || line.at(i) != QLatin1Char(']')) {
        return false;
    }
    ++i;
    if (i >= len || line.at(i) != QLatin1Char(':')) {
        return false;
    }
    ++i;
    while (i < len && (line.at(i) == QLatin1Char(' ') || line.at(i) == QLatin1Char('\t'))) {
        ++i;
    }
    return i < len && !isJsSpace(line.at(i));
}

// Matches TABLE_ROW = /^ {0,3}\|/.
bool isTableRow(QStringView line) noexcept {
    const qsizetype i = skipUpToThreeSpaces(line);
    return i < line.size() && line.at(i) == QLatin1Char('|');
}

// Matches /^ {0,3}\|?[ \t]*:?-{3,}/.
bool isTableDelimiter(QStringView line) noexcept {
    qsizetype i = skipUpToThreeSpaces(line);
    const qsizetype len = line.size();
    if (i < len && line.at(i) == QLatin1Char('|')) {
        ++i;
    }
    while (i < len && (line.at(i) == QLatin1Char(' ') || line.at(i) == QLatin1Char('\t'))) {
        ++i;
    }
    if (i < len && line.at(i) == QLatin1Char(':')) {
        ++i;
    }
    qsizetype dashes = 0;
    while (i < len && line.at(i) == QLatin1Char('-')) {
        ++dashes;
        ++i;
    }
    return dashes >= 3;
}

// Matches QUOTE = /^ {0,3}>/.
bool isQuote(QStringView line) noexcept {
    const qsizetype i = skipUpToThreeSpaces(line);
    return i < line.size() && line.at(i) == QLatin1Char('>');
}

// Matches line.replace(/^\s*(?:[-*+]|\d{1,9}[.)])?\s*/, "").
QStringView stripListMarkerPrefix(QStringView line) noexcept {
    qsizetype i = 0;
    const qsizetype len = line.size();
    while (i < len && isJsSpace(line.at(i))) {
        ++i;
    }
    if (i < len) {
        const QChar c = line.at(i);
        if (c == QLatin1Char('-') || c == QLatin1Char('*') || c == QLatin1Char('+')) {
            ++i;
        } else if (isAsciiDigit(c)) {
            qsizetype j = i;
            while (j < len && isAsciiDigit(line.at(j)) && (j - i) < 9) {
                ++j;
            }
            if (j < len && (line.at(j) == QLatin1Char('.') || line.at(j) == QLatin1Char(')'))) {
                i = j + 1;
            }
        }
    }
    while (i < len && isJsSpace(line.at(i))) {
        ++i;
    }
    return line.sliced(i);
}

// Matches line.replace(/^\s+/, "").
QStringView stripLeadingJsSpace(QStringView line) noexcept {
    qsizetype i = 0;
    while (i < line.size() && isJsSpace(line.at(i))) {
        ++i;
    }
    return line.sliced(i);
}

QString lineBreak(QStringView line) {
    if (line.endsWith(u"\r\n")) {
        return QStringLiteral("\r\n");
    }
    if (line.endsWith(u"\n")) {
        return QStringLiteral("\n");
    }
    return {};
}

QVector<QString> splitRawLines(const QString& source) {
    QVector<QString> lines;
    qsizetype pos = 0;
    const qsizetype len = source.size();
    while (pos < len) {
        const qsizetype nl = source.indexOf(QLatin1Char('\n'), pos);
        if (nl < 0) {
            lines.append(source.mid(pos));
            break;
        }
        lines.append(source.mid(pos, nl - pos + 1));
        pos = nl + 1;
    }
    return lines;
}

qsizetype nextNonBlank(const QVector<QString>& lines, qsizetype from) noexcept {
    qsizetype index = from;
    while (index < lines.size() && isBlank(lines.at(index))) {
        ++index;
    }
    return index;
}

QString joinRange(const QVector<QString>& lines, qsizetype start, qsizetype end) {
    qsizetype total = 0;
    for (qsizetype i = start; i < end; ++i) {
        total += lines.at(i).size();
    }
    QString out;
    out.reserve(total);
    for (qsizetype i = start; i < end; ++i) {
        out.append(lines.at(i));
    }
    return out;
}

struct BlockEndResult {
    qsizetype end = 0;
    MarkdownBlockKind kind = MarkdownBlockKind::Paragraph;
};

BlockEndResult blockEnd(const QVector<QString>& lines, qsizetype start) {
    const QString& first = lines.at(start);
    const QString fence = matchFenceOpen(first);
    if (!fence.isEmpty()) {
        qsizetype index = start + 1;
        while (index < lines.size() && !closesFence(lines.at(index), fence)) {
            ++index;
        }
        return {std::min(index + 1, lines.size()), MarkdownBlockKind::Fence};
    }
    if (isAtxHeading(first)) {
        return {start + 1, MarkdownBlockKind::Heading};
    }
    if (isRule(first)) {
        return {start + 1, MarkdownBlockKind::Rule};
    }
    if (isIndented(first)) {
        qsizetype index = start + 1;
        while (index < lines.size()) {
            if (isBlank(lines.at(index))) {
                const qsizetype next = nextNonBlank(lines, index);
                if (next >= lines.size() || !isIndented(lines.at(next))) {
                    break;
                }
                index = next;
                continue;
            }
            if (!isIndented(lines.at(index))) {
                break;
            }
            ++index;
        }
        return {index, MarkdownBlockKind::IndentedCode};
    }
    if (isListItem(first)) {
        qsizetype index = start + 1;
        while (index < lines.size()) {
            const QString& line = lines.at(index);
            if (isBlank(line)) {
                const qsizetype next = nextNonBlank(lines, index);
                if (next >= lines.size()
                    || !(isListItem(lines.at(next)) || isContinuation(lines.at(next)))) {
                    break;
                }
                index = next;
                continue;
            }
            if (!isContinuation(line)
                && !isListItem(line)
                && (isAtxHeading(line) || !matchFenceOpen(line).isEmpty() || isRule(line))) {
                break;
            }
            const QString innerFence = matchFenceOpen(stripListMarkerPrefix(line));
            if (!innerFence.isEmpty()) {
                ++index;
                while (index < lines.size()) {
                    const QStringView inner = stripLeadingJsSpace(lines.at(index));
                    ++index;
                    if (closesFence(inner, innerFence)) {
                        break;
                    }
                }
                continue;
            }
            ++index;
        }
        return {index, MarkdownBlockKind::List};
    }
    if (startsHtmlComment(first)) {
        qsizetype index = start;
        while (index < lines.size() && !lines.at(index).contains(u"-->")) {
            ++index;
        }
        return {std::min(index + 1, lines.size()), MarkdownBlockKind::Html};
    }
    MarkdownBlockKind kind = MarkdownBlockKind::Paragraph;
    if (startsHtmlBlock(first)) {
        kind = MarkdownBlockKind::Html;
    } else if (isDefinition(first)) {
        kind = MarkdownBlockKind::Definition;
    } else if (isTableRow(first)
               || (start + 1 < lines.size()
                   && isTableDelimiter(lines.at(start + 1))
                   && first.contains(QLatin1Char('|')))) {
        kind = MarkdownBlockKind::Table;
    } else if (isQuote(first)) {
        kind = MarkdownBlockKind::Quote;
    }
    qsizetype index = start + 1;
    while (index < lines.size()) {
        const QString& line = lines.at(index);
        if (isBlank(line)) {
            break;
        }
        if (kind != MarkdownBlockKind::Html
            && (!matchFenceOpen(line).isEmpty() || isAtxHeading(line))) {
            break;
        }
        ++index;
    }
    if (kind == MarkdownBlockKind::Definition) {
        for (qsizetype line = start; line < index; ++line) {
            if (!isDefinition(lines.at(line)) && !isContinuation(lines.at(line))) {
                kind = MarkdownBlockKind::Paragraph;
                break;
            }
        }
    }
    return {index, kind};
}

qsizetype pushBlock(
    const QVector<QString>& lines,
    qsizetype start,
    qsizetype end,
    MarkdownBlockKind kind,
    QVector<MarkdownBlockSource>& blocks) {
    const QString body = joinRange(lines, start, end);
    const QString& last = lines.at(end - 1);
    const QString breakChars = lineBreak(last);
    const qsizetype after = nextNonBlank(lines, end);
    MarkdownBlockSource block;
    block.text = body.left(body.size() - breakChars.size());
    block.gap = breakChars + joinRange(lines, end, after);
    block.kind = kind;
    blocks.append(std::move(block));
    return after;
}

QSet<QString> extractWords(const QString& text) {
    static const QRegularExpression kWordPattern(
        QStringLiteral("[\\p{L}\\p{N}]+"),
        QRegularExpression::UseUnicodePropertiesOption);
    const QString lower = text.toLower();
    QSet<QString> result;
    auto it = kWordPattern.globalMatch(lower);
    while (it.hasNext()) {
        result.insert(it.next().captured(0));
    }
    return result;
}

QVector<std::pair<qsizetype, qsizetype>> commonSubsequence(
    const QVector<QString>& left,
    const QVector<QString>& right) {
    QVector<std::pair<qsizetype, qsizetype>> pairs;
    qsizetype start = 0;
    while (start < left.size() && start < right.size() && left.at(start) == right.at(start)) {
        pairs.append({start, start});
        ++start;
    }
    qsizetype leftEnd = left.size();
    qsizetype rightEnd = right.size();
    QVector<std::pair<qsizetype, qsizetype>> tail;
    while (leftEnd > start && rightEnd > start && left.at(leftEnd - 1) == right.at(rightEnd - 1)) {
        --leftEnd;
        --rightEnd;
        tail.append({leftEnd, rightEnd});
    }
    const qsizetype rows = leftEnd - start;
    const qsizetype cols = rightEnd - start;
    if (rows > 0 && cols > 0) {
        if (static_cast<int64_t>(rows) * static_cast<int64_t>(cols) <= kLcsCellLimit) {
            const size_t width = static_cast<size_t>(cols + 1);
            std::vector<uint32_t> table(static_cast<size_t>(rows + 1) * width, 0);
            for (qsizetype i = rows - 1; i >= 0; --i) {
                for (qsizetype j = cols - 1; j >= 0; --j) {
                    const size_t ui = static_cast<size_t>(i);
                    const size_t uj = static_cast<size_t>(j);
                    if (left.at(start + i) == right.at(start + j)) {
                        table[ui * width + uj] = table[(ui + 1) * width + (uj + 1)] + 1;
                    } else {
                        table[ui * width + uj] = std::max(
                            table[(ui + 1) * width + uj],
                            table[ui * width + (uj + 1)]);
                    }
                }
            }
            qsizetype i = 0;
            qsizetype j = 0;
            while (i < rows && j < cols) {
                const size_t ui = static_cast<size_t>(i);
                const size_t uj = static_cast<size_t>(j);
                if (left.at(start + i) == right.at(start + j)) {
                    pairs.append({start + i, start + j});
                    ++i;
                    ++j;
                } else if (table[(ui + 1) * width + uj] >= table[ui * width + (uj + 1)]) {
                    ++i;
                } else {
                    ++j;
                }
            }
        } else {
            QHash<QString, qsizetype> counts;
            for (qsizetype i = start; i < leftEnd; ++i) {
                counts[left.at(i)] += 1;
            }
            QHash<QString, qsizetype> position;
            for (qsizetype i = start; i < leftEnd; ++i) {
                if (counts.value(left.at(i)) == 1) {
                    position.insert(left.at(i), i);
                }
            }
            qsizetype last = start - 1;
            for (qsizetype j = start; j < rightEnd; ++j) {
                const auto it = position.constFind(right.at(j));
                if (it != position.constEnd() && it.value() > last) {
                    pairs.append({it.value(), j});
                    last = it.value();
                }
            }
        }
    }
    for (qsizetype k = tail.size() - 1; k >= 0; --k) {
        pairs.append(tail.at(k));
    }
    return pairs;
}

QSet<qsizetype> increasingSubsequence(const QVector<qsizetype>& values) {
    QVector<qsizetype> tails;
    QVector<qsizetype> parent(values.size(), -1);
    for (qsizetype index = 0; index < values.size(); ++index) {
        qsizetype low = 0;
        qsizetype high = tails.size();
        while (low < high) {
            const qsizetype mid = low + ((high - low) / 2);
            if (values.at(tails.at(mid)) < values.at(index)) {
                low = mid + 1;
            } else {
                high = mid;
            }
        }
        if (low > 0) {
            parent[index] = tails.at(low - 1);
        }
        if (low == tails.size()) {
            tails.append(index);
        } else {
            tails[low] = index;
        }
    }
    QSet<qsizetype> kept;
    qsizetype cursor = tails.isEmpty() ? -1 : tails.back();
    while (cursor != -1) {
        kept.insert(cursor);
        cursor = parent.at(cursor);
    }
    return kept;
}

bool sameContent(const MarkdownBlock& a, const MarkdownBlock& b) noexcept {
    return a.text == b.text && a.gap == b.gap;
}

}  // namespace

QString markdownBlockKindToString(MarkdownBlockKind kind) {
    switch (kind) {
    case MarkdownBlockKind::FrontMatter:
        return QStringLiteral("front_matter");
    case MarkdownBlockKind::Fence:
        return QStringLiteral("fence");
    case MarkdownBlockKind::Heading:
        return QStringLiteral("heading");
    case MarkdownBlockKind::Rule:
        return QStringLiteral("rule");
    case MarkdownBlockKind::List:
        return QStringLiteral("list");
    case MarkdownBlockKind::Html:
        return QStringLiteral("html");
    case MarkdownBlockKind::IndentedCode:
        return QStringLiteral("indented_code");
    case MarkdownBlockKind::Definition:
        return QStringLiteral("definition");
    case MarkdownBlockKind::Table:
        return QStringLiteral("table");
    case MarkdownBlockKind::Quote:
        return QStringLiteral("quote");
    case MarkdownBlockKind::Paragraph:
        return QStringLiteral("paragraph");
    }
    return QStringLiteral("paragraph");
}

std::optional<MarkdownBlockKind> markdownBlockKindFromString(const QString& value) {
    if (value == u"front_matter") return MarkdownBlockKind::FrontMatter;
    if (value == u"fence") return MarkdownBlockKind::Fence;
    if (value == u"heading") return MarkdownBlockKind::Heading;
    if (value == u"rule") return MarkdownBlockKind::Rule;
    if (value == u"list") return MarkdownBlockKind::List;
    if (value == u"html") return MarkdownBlockKind::Html;
    if (value == u"indented_code") return MarkdownBlockKind::IndentedCode;
    if (value == u"definition") return MarkdownBlockKind::Definition;
    if (value == u"table") return MarkdownBlockKind::Table;
    if (value == u"quote") return MarkdownBlockKind::Quote;
    if (value == u"paragraph") return MarkdownBlockKind::Paragraph;
    return std::nullopt;
}

QString markdownBlockAuthorKindToString(MarkdownBlockAuthorKind kind) {
    switch (kind) {
    case MarkdownBlockAuthorKind::Person:
        return QStringLiteral("person");
    case MarkdownBlockAuthorKind::Agent:
        return QStringLiteral("agent");
    case MarkdownBlockAuthorKind::Workflow:
        return QStringLiteral("workflow");
    case MarkdownBlockAuthorKind::Outside:
        return QStringLiteral("outside");
    }
    return QStringLiteral("person");
}

std::optional<MarkdownBlockAuthorKind> markdownBlockAuthorKindFromString(const QString& value) {
    if (value == u"person") return MarkdownBlockAuthorKind::Person;
    if (value == u"agent") return MarkdownBlockAuthorKind::Agent;
    if (value == u"workflow") return MarkdownBlockAuthorKind::Workflow;
    if (value == u"outside") return MarkdownBlockAuthorKind::Outside;
    return std::nullopt;
}

QString markdownBlockOpKindToString(MarkdownBlockOpKind kind) {
    switch (kind) {
    case MarkdownBlockOpKind::Create:
        return QStringLiteral("create");
    case MarkdownBlockOpKind::Delete:
        return QStringLiteral("delete");
    case MarkdownBlockOpKind::Move:
        return QStringLiteral("move");
    case MarkdownBlockOpKind::SetContent:
        return QStringLiteral("set_content");
    }
    return QStringLiteral("set_content");
}

std::optional<MarkdownBlockOpKind> markdownBlockOpKindFromString(const QString& value) {
    if (value == u"create") return MarkdownBlockOpKind::Create;
    if (value == u"delete") return MarkdownBlockOpKind::Delete;
    if (value == u"move") return MarkdownBlockOpKind::Move;
    if (value == u"set_content") return MarkdownBlockOpKind::SetContent;
    return std::nullopt;
}

QString markdownBlockConflictReasonToString(MarkdownBlockConflictReason reason) {
    switch (reason) {
    case MarkdownBlockConflictReason::Modified:
        return QStringLiteral("modified");
    case MarkdownBlockConflictReason::Deleted:
        return QStringLiteral("deleted");
    }
    return QStringLiteral("modified");
}

std::optional<MarkdownBlockConflictReason> markdownBlockConflictReasonFromString(const QString& value) {
    if (value == u"modified") return MarkdownBlockConflictReason::Modified;
    if (value == u"deleted") return MarkdownBlockConflictReason::Deleted;
    return std::nullopt;
}

MarkdownBlockOp MarkdownBlockOp::create(
    QString id,
    std::optional<QString> after,
    QString text,
    QString gap,
    MarkdownBlockKind kind,
    MarkdownBlockAuthor author) {
    MarkdownBlockOp result;
    result.op = MarkdownBlockOpKind::Create;
    result.id = std::move(id);
    result.after = std::move(after);
    result.text = std::move(text);
    result.gap = std::move(gap);
    result.kind = kind;
    result.author = std::move(author);
    return result;
}

MarkdownBlockOp MarkdownBlockOp::remove(QString id, MarkdownBlockAuthor author) {
    MarkdownBlockOp result;
    result.op = MarkdownBlockOpKind::Delete;
    result.id = std::move(id);
    result.author = std::move(author);
    return result;
}

MarkdownBlockOp MarkdownBlockOp::move(
    QString id,
    std::optional<QString> after,
    MarkdownBlockAuthor author) {
    MarkdownBlockOp result;
    result.op = MarkdownBlockOpKind::Move;
    result.id = std::move(id);
    result.after = std::move(after);
    result.author = std::move(author);
    return result;
}

MarkdownBlockOp MarkdownBlockOp::setContent(
    QString id,
    QString text,
    QString gap,
    MarkdownBlockKind kind,
    MarkdownBlockAuthor author) {
    MarkdownBlockOp result;
    result.op = MarkdownBlockOpKind::SetContent;
    result.id = std::move(id);
    result.text = std::move(text);
    result.gap = std::move(gap);
    result.kind = kind;
    result.author = std::move(author);
    return result;
}

MarkdownSplitResult splitMarkdownBlocks(const QString& source) {
    const QVector<QString> lines = splitRawLines(source);
    const qsizetype firstContent = nextNonBlank(lines, 0);
    const QString leading = joinRange(lines, 0, firstContent);
    QVector<MarkdownBlockSource> blocks;
    qsizetype index = firstContent;

    if (index == 0 && !lines.isEmpty() && isFrontMatterOpen(lines.at(0))) {
        qsizetype close = 1;
        while (close < lines.size() && !isFrontMatterClose(lines.at(close))) {
            ++close;
        }
        const qsizetype content = nextNonBlank(lines, 1);
        if (close < lines.size() && (close == 1 || (content == 1 && isYamlStart(lines.at(1))))) {
            index = pushBlock(lines, 0, close + 1, MarkdownBlockKind::FrontMatter, blocks);
        }
    }

    while (index < lines.size()) {
        const BlockEndResult result = blockEnd(lines, index);
        index = pushBlock(lines, index, std::max(result.end, index + 1), result.kind, blocks);
    }
    return {leading, std::move(blocks)};
}

QString joinMarkdownBlocks(const QString& leading, const QVector<MarkdownBlockSource>& blocks) {
    qsizetype total = leading.size();
    for (const auto& block : blocks) {
        total += block.text.size() + block.gap.size();
    }
    QString out;
    out.reserve(total);
    out.append(leading);
    for (const auto& block : blocks) {
        out.append(block.text);
        out.append(block.gap);
    }
    return out;
}

QString joinMarkdownBlocks(const QString& leading, const QVector<MarkdownBlock>& blocks) {
    qsizetype total = leading.size();
    for (const auto& block : blocks) {
        total += block.text.size() + block.gap.size();
    }
    QString out;
    out.reserve(total);
    out.append(leading);
    for (const auto& block : blocks) {
        out.append(block.text);
        out.append(block.gap);
    }
    return out;
}

QString serializeMarkdownBlocks(const MarkdownBlockDocument& document) {
    return joinMarkdownBlocks(document.leading, document.blocks);
}

QString hashMarkdownBlock(const QString& text) {
    uint32_t h1 = 0xdeadbeefu;
    uint32_t h2 = 0x41c6ce57u;
    for (qsizetype index = 0; index < text.size(); ++index) {
        const uint32_t code = static_cast<uint32_t>(text.at(index).unicode());
        h1 = (h1 ^ code) * 2654435761u;
        h2 = (h2 ^ code) * 1597334677u;
    }
    h1 = ((h1 ^ (h1 >> 16u)) * 2246822507u) ^ ((h2 ^ (h2 >> 13u)) * 3266489909u);
    h2 = ((h2 ^ (h2 >> 16u)) * 2246822507u) ^ ((h1 ^ (h1 >> 13u)) * 3266489909u);
    const uint64_t value = (static_cast<uint64_t>(h2 & 0x1FFFFFu) << 32u) | static_cast<uint64_t>(h1);
    return QString::number(value, 16).rightJustified(14, QLatin1Char('0'));
}

double markdownBlockSimilarity(const QString& a, const QString& b) {
    const QSet<QString> left = extractWords(a);
    const QSet<QString> right = extractWords(b);
    if (left.isEmpty() && right.isEmpty()) {
        return jsTrim(a) == jsTrim(b) ? 1.0 : 0.0;
    }
    qsizetype shared = 0;
    for (const QString& word : left) {
        if (right.contains(word)) {
            ++shared;
        }
    }
    return (2.0 * static_cast<double>(shared)) / static_cast<double>(left.size() + right.size());
}

QVector<MarkdownBlock> identifyBlocks(
    const QVector<KnownMarkdownBlock>& previous,
    const QVector<MarkdownBlockSource>& next,
    const std::function<QString()>& newId) {
    QVector<QString> previousHashes;
    previousHashes.reserve(previous.size());
    for (const auto& block : previous) {
        if (block.hash.has_value()) {
            previousHashes.append(*block.hash);
        } else {
            previousHashes.append(hashMarkdownBlock(block.text.value_or(QString())));
        }
    }

    QVector<QString> nextHashes;
    nextHashes.reserve(next.size());
    for (const auto& block : next) {
        nextHashes.append(hashMarkdownBlock(block.text));
    }

    QVector<std::optional<QString>> assigned(next.size(), std::nullopt);
    QSet<qsizetype> used;

    const auto anchors = commonSubsequence(previousHashes, nextHashes);
    for (const auto& [i, j] : anchors) {
        assigned[j] = previous.at(i).id;
        used.insert(i);
    }

    // Moved blocks: the same content elsewhere keeps its id.
    QHash<QString, std::deque<qsizetype>> freeByHash;
    for (qsizetype i = 0; i < previousHashes.size(); ++i) {
        if (used.contains(i)) {
            continue;
        }
        freeByHash[previousHashes.at(i)].push_back(i);
    }
    for (qsizetype j = 0; j < nextHashes.size(); ++j) {
        if (assigned.at(j).has_value()) {
            continue;
        }
        auto it = freeByHash.find(nextHashes.at(j));
        if (it == freeByHash.end() || it->empty()) {
            continue;
        }
        const qsizetype i = it->front();
        it->pop_front();
        assigned[j] = previous.at(i).id;
        used.insert(i);
    }

    // Edited blocks: pair by position inside each gap between anchors.
    QVector<std::pair<qsizetype, qsizetype>> bounds;
    bounds.reserve(anchors.size() + 2);
    bounds.append({-1, -1});
    for (const auto& anchor : anchors) {
        bounds.append(anchor);
    }
    bounds.append({previous.size(), next.size()});

    for (qsizetype k = 0; k + 1 < bounds.size(); ++k) {
        QVector<qsizetype> left;
        for (qsizetype i = bounds.at(k).first + 1; i < bounds.at(k + 1).first; ++i) {
            if (!used.contains(i)) {
                left.append(i);
            }
        }
        QVector<qsizetype> right;
        for (qsizetype j = bounds.at(k).second + 1; j < bounds.at(k + 1).second; ++j) {
            if (!assigned.at(j).has_value()) {
                right.append(j);
            }
        }
        const bool textsKnown = std::all_of(left.cbegin(), left.cend(), [&](qsizetype i) {
            return previous.at(i).text.has_value();
        });
        if (!textsKnown && left.size() != right.size()) {
            continue;
        }
        qsizetype cursor = 0;
        for (const qsizetype j : right) {
            while (cursor < left.size()) {
                const qsizetype i = left.at(cursor);
                const std::optional<QString>& text = previous.at(i).text;
                if (!text.has_value()
                    || next.at(j).kind == MarkdownBlockKind::Rule
                    || markdownBlockSimilarity(*text, next.at(j).text) >= kSimilarThreshold) {
                    if (!text.has_value() && next.at(j).kind == MarkdownBlockKind::Rule) {
                        break;
                    }
                    assigned[j] = previous.at(i).id;
                    used.insert(i);
                    ++cursor;
                    break;
                }
                if (textsKnown
                    && cursor + 1 < left.size()
                    && markdownBlockSimilarity(
                           previous.at(left.at(cursor + 1)).text.value_or(QString()),
                           next.at(j).text)
                        >= kSimilarThreshold) {
                    ++cursor;
                    continue;
                }
                break;
            }
        }
    }

    QSet<QString> seen;
    QVector<MarkdownBlock> result;
    result.reserve(next.size());
    for (qsizetype j = 0; j < next.size(); ++j) {
        QString id = assigned.at(j).value_or(QString());
        if (!assigned.at(j).has_value() || seen.contains(id)) {
            id = newId();
        }
        seen.insert(id);
        result.append(MarkdownBlock{
            std::move(id),
            next.at(j).text,
            next.at(j).gap,
            next.at(j).kind,
        });
    }
    return result;
}

QVector<MarkdownBlock> identifyBlocks(
    const QVector<MarkdownBlock>& previous,
    const QVector<MarkdownBlockSource>& next,
    const std::function<QString()>& newId) {
    QVector<KnownMarkdownBlock> known;
    known.reserve(previous.size());
    for (const auto& block : previous) {
        known.append(KnownMarkdownBlock{block.id, std::nullopt, block.text});
    }
    return identifyBlocks(known, next, newId);
}

QVector<MarkdownBlockOp> diffBlocks(
    const QVector<MarkdownBlock>& base,
    const QVector<MarkdownBlock>& next,
    const MarkdownBlockAuthor& author) {
    QHash<QString, qsizetype> baseIndex;
    baseIndex.reserve(base.size());
    for (qsizetype i = 0; i < base.size(); ++i) {
        baseIndex.insert(base.at(i).id, i);
    }

    QSet<QString> nextIds;
    nextIds.reserve(next.size());
    for (const auto& block : next) {
        nextIds.insert(block.id);
    }

    QVector<MarkdownBlockOp> ops;
    for (const auto& block : base) {
        if (!nextIds.contains(block.id)) {
            ops.append(MarkdownBlockOp::remove(block.id, author));
        }
    }

    QVector<QString> commonIds;
    QVector<qsizetype> order;
    for (const auto& block : next) {
        const auto it = baseIndex.constFind(block.id);
        if (it != baseIndex.constEnd()) {
            commonIds.append(block.id);
            order.append(it.value());
        }
    }

    const QSet<qsizetype> stay = increasingSubsequence(order);
    QSet<QString> staying;
    for (qsizetype i = 0; i < commonIds.size(); ++i) {
        if (stay.contains(i)) {
            staying.insert(commonIds.at(i));
        }
    }

    for (qsizetype index = 0; index < next.size(); ++index) {
        const auto& block = next.at(index);
        const std::optional<QString> after =
            index == 0 ? std::nullopt : std::optional<QString>(next.at(index - 1).id);
        const auto it = baseIndex.constFind(block.id);
        if (it == baseIndex.constEnd()) {
            ops.append(MarkdownBlockOp::create(
                block.id, after, block.text, block.gap, block.kind, author));
            continue;
        }
        if (!staying.contains(block.id)) {
            ops.append(MarkdownBlockOp::move(block.id, after, author));
        }
        const auto& old = base.at(it.value());
        if (old.text != block.text || old.gap != block.gap) {
            ops.append(MarkdownBlockOp::setContent(
                block.id, block.text, block.gap, block.kind, author));
        }
    }
    return ops;
}

QVector<MarkdownBlock> applyBlockOps(
    const QVector<MarkdownBlock>& blocks,
    const QVector<MarkdownBlockOp>& ops) {
    QVector<MarkdownBlock> list = blocks;
    const auto indexOf = [&list](const QString& id) -> qsizetype {
        for (qsizetype i = 0; i < list.size(); ++i) {
            if (list.at(i).id == id) {
                return i;
            }
        }
        return -1;
    };
    const auto insertAfter = [&list, &indexOf](MarkdownBlock block, const std::optional<QString>& after) {
        const qsizetype anchor = after.has_value() ? indexOf(*after) : -1;
        list.insert(anchor + 1, std::move(block));
    };

    for (const auto& op : ops) {
        const qsizetype at = indexOf(op.id);
        switch (op.op) {
        case MarkdownBlockOpKind::Create:
            if (at != -1) {
                break;
            }
            insertAfter(MarkdownBlock{op.id, op.text, op.gap, op.kind}, op.after);
            break;
        case MarkdownBlockOpKind::Delete:
            if (at != -1) {
                list.removeAt(at);
            }
            break;
        case MarkdownBlockOpKind::Move:
            if (at == -1) {
                break;
            }
            {
                MarkdownBlock block = list.takeAt(at);
                insertAfter(std::move(block), op.after);
            }
            break;
        case MarkdownBlockOpKind::SetContent:
            if (at != -1) {
                list[at].text = op.text;
                list[at].gap = op.gap;
                list[at].kind = op.kind;
            }
            break;
        }
    }
    return list;
}

OutsideWriteResult convertOutsideWrite(
    const MarkdownBlockDocument& base,
    const QString& source,
    const MarkdownBlockAuthor& author,
    const std::function<QString()>& newId) {
    const MarkdownSplitResult split = splitMarkdownBlocks(source);
    QVector<MarkdownBlock> blocks = identifyBlocks(base.blocks, split.blocks, newId);
    QVector<MarkdownBlockOp> ops = diffBlocks(base.blocks, blocks, author);
    return {
        MarkdownBlockDocument{split.leading, std::move(blocks)},
        std::move(ops),
    };
}

MergeBlockDocumentsResult mergeBlockDocuments(
    const MarkdownBlockDocument& base,
    const MarkdownBlockDocument& local,
    const MarkdownBlockDocument& remote) {
    QHash<QString, MarkdownBlock> baseById;
    baseById.reserve(base.blocks.size());
    for (const auto& block : base.blocks) {
        baseById.insert(block.id, block);
    }

    QHash<QString, MarkdownBlock> localById;
    localById.reserve(local.blocks.size());
    for (const auto& block : local.blocks) {
        localById.insert(block.id, block);
    }

    QHash<QString, MarkdownBlock> remoteById;
    remoteById.reserve(remote.blocks.size());
    for (const auto& block : remote.blocks) {
        remoteById.insert(block.id, block);
    }

    QVector<MarkdownBlockConflict> conflicts;
    QSet<QString> refused;
    QVector<MarkdownBlock> result;

    for (const auto& block : local.blocks) {
        const auto beforeIt = baseById.constFind(block.id);
        const auto outsideIt = remoteById.constFind(block.id);
        if (beforeIt == baseById.constEnd()) {
            result.append(block);
            continue;
        }
        const MarkdownBlock& before = beforeIt.value();
        const bool localChanged = !sameContent(before, block);
        if (outsideIt == remoteById.constEnd()) {
            if (localChanged) {
                conflicts.append(MarkdownBlockConflict{
                    block.id,
                    MarkdownBlockConflictReason::Deleted,
                    block.text,
                    std::nullopt,
                });
                refused.insert(block.id);
                result.append(block);
            }
            continue;
        }
        const MarkdownBlock& outside = outsideIt.value();
        const bool remoteChanged = !sameContent(before, outside);
        if (!remoteChanged || sameContent(block, outside)) {
            result.append(block);
        } else if (!localChanged) {
            result.append(MarkdownBlock{block.id, outside.text, outside.gap, outside.kind});
        } else {
            conflicts.append(MarkdownBlockConflict{
                block.id,
                MarkdownBlockConflictReason::Modified,
                block.text,
                outside.text,
            });
            refused.insert(block.id);
            result.append(block);
        }
    }

    // Blocks the draft deleted: an outside change to one is refused.
    for (const auto& block : base.blocks) {
        if (localById.contains(block.id)) {
            continue;
        }
        const auto outsideIt = remoteById.constFind(block.id);
        if (outsideIt != remoteById.constEnd() && !sameContent(block, outsideIt.value())) {
            conflicts.append(MarkdownBlockConflict{
                block.id,
                MarkdownBlockConflictReason::Deleted,
                std::nullopt,
                outsideIt.value().text,
            });
            refused.insert(block.id);
        }
    }

    // Blocks the outside write created, after their nearest predecessor there.
    for (qsizetype index = 0; index < remote.blocks.size(); ++index) {
        const auto& block = remote.blocks.at(index);
        if (baseById.contains(block.id) || localById.contains(block.id)) {
            continue;
        }
        qsizetype anchor = -1;
        for (qsizetype k = index - 1; k >= 0; --k) {
            const QString& predId = remote.blocks.at(k).id;
            for (qsizetype r = 0; r < result.size(); ++r) {
                if (result.at(r).id == predId) {
                    anchor = r;
                    break;
                }
            }
            if (anchor != -1) {
                break;
            }
        }
        result.insert(anchor + 1, block);
    }

    const QString leading = local.leading != base.leading ? local.leading : remote.leading;
    QVector<MarkdownBlock> nextBaseBlocks;
    nextBaseBlocks.reserve(remote.blocks.size());
    for (const auto& block : remote.blocks) {
        if (refused.contains(block.id)) {
            const auto beforeIt = baseById.constFind(block.id);
            if (beforeIt != baseById.constEnd()) {
                nextBaseBlocks.append(beforeIt.value());
            }
        } else {
            nextBaseBlocks.append(block);
        }
    }
    for (const auto& block : base.blocks) {
        if (refused.contains(block.id) && !remoteById.contains(block.id)) {
            nextBaseBlocks.append(block);
        }
    }

    return {
        MarkdownBlockDocument{leading, std::move(result)},
        std::move(conflicts),
        MarkdownBlockDocument{remote.leading, std::move(nextBaseBlocks)},
    };
}

}  // namespace nt::document_editor
