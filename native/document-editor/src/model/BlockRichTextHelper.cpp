#include "model/BlockRichTextHelper.h"

#include <QFont>
#include <QRegularExpression>
#include <QTextBlock>
#include <QTextBlockFormat>
#include <QTextCharFormat>
#include <QTextCursor>
#include <QTextFragment>
#include <QTextLayout>
#include <algorithm>
#include <vector>

namespace nt::document_editor {

namespace {

constexpr int kPropInlineCode = QTextFormat::UserProperty + 1;
constexpr int kPropLinkUrl = QTextFormat::UserProperty + 2;
constexpr int kPropListIndent = QTextFormat::UserProperty + 10;
constexpr int kPropListMarker = QTextFormat::UserProperty + 11;
constexpr int kPropTaskChecked = QTextFormat::UserProperty + 12;
constexpr int kPropListNumber = QTextFormat::UserProperty + 13;
constexpr int kPropQuoteDepth = QTextFormat::UserProperty + 14;
constexpr int kPropHeadingLevel = QTextFormat::UserProperty + 15;

struct InlineStyle {
    bool bold = false;
    bool italic = false;
    bool strike = false;
    bool code = false;
    QString linkUrl;

    bool operator==(const InlineStyle &) const = default;
};

struct InlineRun {
    QString text;
    InlineStyle style;
};

bool isAsciiPunctuation(QChar ch) noexcept {
    const ushort u = ch.unicode();
    return (u >= 0x21 && u <= 0x2F) || (u >= 0x3A && u <= 0x40) ||
           (u >= 0x5B && u <= 0x60) || (u >= 0x7B && u <= 0x7E);
}

qsizetype findClosingBacktickRun(const QString &text, qsizetype from, qsizetype tickLen) {
    qsizetype i = from;
    while (i < text.size()) {
        if (text.at(i) == QLatin1Char('`')) {
            qsizetype run = 0;
            while (i + run < text.size() && text.at(i + run) == QLatin1Char('`')) {
                ++run;
            }
            if (run == tickLen) {
                return i;
            }
            i += run;
            continue;
        }
        ++i;
    }
    return -1;
}

qsizetype findClosingDelimiter(
    const QString &text,
    qsizetype from,
    QChar delim,
    qsizetype runLen) {
    for (qsizetype i = from; i < text.size(); ++i) {
        if (text.at(i) == QLatin1Char('\\') && i + 1 < text.size()) {
            ++i;
            continue;
        }
        if (text.at(i) == QLatin1Char('`')) {
            qsizetype ticks = 0;
            while (i + ticks < text.size() && text.at(i + ticks) == QLatin1Char('`')) {
                ++ticks;
            }
            const qsizetype closeTick = findClosingBacktickRun(text, i + ticks, ticks);
            if (closeTick >= 0) {
                i = closeTick + ticks - 1;
                continue;
            }
            i += ticks - 1;
            continue;
        }
        if (text.at(i) == delim) {
            qsizetype run = 0;
            while (i + run < text.size() && text.at(i + run) == delim) {
                ++run;
            }
            if (run >= runLen && i > from && !text.at(i - 1).isSpace()) {
                const qsizetype closeStart = i + (run - runLen);
                const qsizetype closeEnd = closeStart + runLen;
                if (delim != QLatin1Char('_') || closeEnd >= text.size() ||
                    !text.at(closeEnd).isLetterOrNumber()) {
                    return closeStart;
                }
            }
            i += run - 1;
        }
    }
    return -1;
}

bool matchMarkdownLink(
    const QString &text,
    qsizetype start,
    qsizetype &labelStart,
    qsizetype &labelEnd,
    qsizetype &urlStart,
    qsizetype &urlEnd,
    qsizetype &totalEnd) {
    if (start >= text.size() || text.at(start) != QLatin1Char('[')) {
        return false;
    }
    int bracketDepth = 0;
    qsizetype closeBracket = -1;
    for (qsizetype i = start + 1; i < text.size(); ++i) {
        if (text.at(i) == QLatin1Char('\\') && i + 1 < text.size()) {
            ++i;
            continue;
        }
        if (text.at(i) == QLatin1Char('`')) {
            qsizetype ticks = 0;
            while (i + ticks < text.size() && text.at(i + ticks) == QLatin1Char('`')) {
                ++ticks;
            }
            const qsizetype closeTick = findClosingBacktickRun(text, i + ticks, ticks);
            if (closeTick >= 0) {
                i = closeTick + ticks - 1;
                continue;
            }
            i += ticks - 1;
            continue;
        }
        if (text.at(i) == QLatin1Char('[')) {
            ++bracketDepth;
        } else if (text.at(i) == QLatin1Char(']')) {
            if (bracketDepth == 0) {
                closeBracket = i;
                break;
            }
            --bracketDepth;
        }
    }
    if (closeBracket < 0 || closeBracket + 1 >= text.size() ||
        text.at(closeBracket + 1) != QLatin1Char('(')) {
        return false;
    }

    const qsizetype openParen = closeBracket + 1;
    int parenDepth = 0;
    qsizetype closeParen = -1;
    for (qsizetype i = openParen + 1; i < text.size(); ++i) {
        if (text.at(i) == QLatin1Char('\\') && i + 1 < text.size()) {
            ++i;
            continue;
        }
        if (text.at(i) == QLatin1Char('(')) {
            ++parenDepth;
        } else if (text.at(i) == QLatin1Char(')')) {
            if (parenDepth == 0) {
                closeParen = i;
                break;
            }
            --parenDepth;
        }
    }
    if (closeParen < 0) {
        return false;
    }

    labelStart = start + 1;
    labelEnd = closeBracket;
    urlStart = openParen + 1;
    urlEnd = closeParen;
    totalEnd = closeParen + 1;
    return true;
}

void appendInlineRun(std::vector<InlineRun> &runs, const QString &text, const InlineStyle &style) {
    if (text.isEmpty()) {
        return;
    }
    if (!runs.empty() && runs.back().style == style) {
        runs.back().text.append(text);
    } else {
        runs.push_back(InlineRun{text, style});
    }
}

void parseInlineMarkdownImpl(
    const QString &text,
    const InlineStyle &baseStyle,
    std::vector<InlineRun> &out,
    int depth) {
    if (depth > 8) {
        appendInlineRun(out, text, baseStyle);
        return;
    }

    qsizetype i = 0;
    const qsizetype n = text.size();
    QString plain;

    auto flushPlain = [&]() {
        if (!plain.isEmpty()) {
            appendInlineRun(out, plain, baseStyle);
            plain.clear();
        }
    };

    while (i < n) {
        const QChar ch = text.at(i);

        // 1. Backslash escape
        if (ch == QLatin1Char('\\') && i + 1 < n && isAsciiPunctuation(text.at(i + 1))) {
            plain.append(text.at(i + 1));
            i += 2;
            continue;
        }

        // 2. Inline code span
        if (ch == QLatin1Char('`')) {
            qsizetype ticks = 0;
            while (i + ticks < n && text.at(i + ticks) == QLatin1Char('`')) {
                ++ticks;
            }
            const qsizetype closePos = findClosingBacktickRun(text, i + ticks, ticks);
            if (closePos >= 0) {
                flushPlain();
                QString code = text.mid(i + ticks, closePos - (i + ticks));
                if (code.size() >= 2 && code.startsWith(QLatin1Char(' ')) &&
                    code.endsWith(QLatin1Char(' ')) && !code.trimmed().isEmpty()) {
                    code = code.mid(1, code.size() - 2);
                }
                InlineStyle codeStyle = baseStyle;
                codeStyle.code = true;
                appendInlineRun(out, code, codeStyle);
                i = closePos + ticks;
                continue;
            }
            plain.append(text.mid(i, ticks));
            i += ticks;
            continue;
        }

        // 3. Markdown link: [label](url)
        if (ch == QLatin1Char('[') && baseStyle.linkUrl.isEmpty()) {
            qsizetype labelStart = 0;
            qsizetype labelEnd = 0;
            qsizetype urlStart = 0;
            qsizetype urlEnd = 0;
            qsizetype totalEnd = 0;
            if (matchMarkdownLink(text, i, labelStart, labelEnd, urlStart, urlEnd, totalEnd)) {
                flushPlain();
                QString url = text.mid(urlStart, urlEnd - urlStart).trimmed();
                if (url.startsWith(QLatin1Char('<')) && url.endsWith(QLatin1Char('>')) &&
                    url.size() >= 2) {
                    url = url.mid(1, url.size() - 2);
                }
                InlineStyle linkStyle = baseStyle;
                linkStyle.linkUrl = url;
                parseInlineMarkdownImpl(
                    text.mid(labelStart, labelEnd - labelStart),
                    linkStyle,
                    out,
                    depth + 1);
                i = totalEnd;
                continue;
            }
        }

        // 4. Angle-bracket autolink: <https://...> or <mailto:...>
        if (ch == QLatin1Char('<') && baseStyle.linkUrl.isEmpty()) {
            const qsizetype closeGt = text.indexOf(QLatin1Char('>'), i + 1);
            if (closeGt > i + 1) {
                const QString inner = text.mid(i + 1, closeGt - (i + 1));
                if (inner.startsWith(QLatin1StringView("https://")) ||
                    inner.startsWith(QLatin1StringView("http://")) ||
                    inner.startsWith(QLatin1StringView("mailto:"))) {
                    flushPlain();
                    InlineStyle linkStyle = baseStyle;
                    linkStyle.linkUrl = inner;
                    appendInlineRun(out, inner, linkStyle);
                    i = closeGt + 1;
                    continue;
                }
            }
        }

        // 5. Bare autolink: https://... or http://...
        if (ch == QLatin1Char('h') && baseStyle.linkUrl.isEmpty() &&
            (text.mid(i).startsWith(QLatin1StringView("https://")) ||
             text.mid(i).startsWith(QLatin1StringView("http://")))) {
            if (i == 0 || text.at(i - 1).isSpace() || text.at(i - 1) == QLatin1Char('(')) {
                qsizetype end = i;
                while (end < n && !text.at(end).isSpace() && text.at(end) != QLatin1Char('<') &&
                       text.at(end) != QLatin1Char('>')) {
                    ++end;
                }
                while (end > i) {
                    const QChar last = text.at(end - 1);
                    if (last == QLatin1Char('.') || last == QLatin1Char(',') ||
                        last == QLatin1Char(';') || last == QLatin1Char(':') ||
                        last == QLatin1Char('!') || last == QLatin1Char('?') ||
                        last == QLatin1Char(')') || last == QLatin1Char(']')) {
                        --end;
                    } else {
                        break;
                    }
                }
                const QString url = text.mid(i, end - i);
                if (url.size() > 8) {
                    flushPlain();
                    InlineStyle linkStyle = baseStyle;
                    linkStyle.linkUrl = url;
                    appendInlineRun(out, url, linkStyle);
                    i = end;
                    continue;
                }
            }
        }

        // 6. Strikethrough: ~~text~~
        if (ch == QLatin1Char('~') && i + 1 < n && text.at(i + 1) == QLatin1Char('~') &&
            (i + 2 >= n || text.at(i + 2) != QLatin1Char('~'))) {
            if (i + 2 < n && !text.at(i + 2).isSpace()) {
                const qsizetype closePos = findClosingDelimiter(text, i + 2, QLatin1Char('~'), 2);
                if (closePos >= 0) {
                    flushPlain();
                    InlineStyle strikeStyle = baseStyle;
                    strikeStyle.strike = true;
                    parseInlineMarkdownImpl(
                        text.mid(i + 2, closePos - (i + 2)),
                        strikeStyle,
                        out,
                        depth + 1);
                    i = closePos + 2;
                    continue;
                }
            }
        }

        // 7. Bold / Italic: ***, **, *, ___, __, _
        if (ch == QLatin1Char('*') || ch == QLatin1Char('_')) {
            const bool underscoreWordBoundaryOk =
                (ch != QLatin1Char('_')) || (i == 0 || !text.at(i - 1).isLetterOrNumber());
            if (underscoreWordBoundaryOk) {
                qsizetype run = 0;
                while (i + run < n && text.at(i + run) == ch) {
                    ++run;
                }
                bool matched = false;
                for (const qsizetype tryLen : {qsizetype(3), qsizetype(2), qsizetype(1)}) {
                    if (run < tryLen) {
                        continue;
                    }
                    if (i + tryLen < n && !text.at(i + tryLen).isSpace()) {
                        const qsizetype closePos =
                            findClosingDelimiter(text, i + tryLen, ch, tryLen);
                        if (closePos >= 0) {
                            flushPlain();
                            InlineStyle emphStyle = baseStyle;
                            if (tryLen == 3) {
                                emphStyle.bold = true;
                                emphStyle.italic = true;
                            } else if (tryLen == 2) {
                                emphStyle.bold = true;
                            } else {
                                emphStyle.italic = true;
                            }
                            parseInlineMarkdownImpl(
                                text.mid(i + tryLen, closePos - (i + tryLen)),
                                emphStyle,
                                out,
                                depth + 1);
                            i = closePos + tryLen;
                            matched = true;
                            break;
                        }
                    }
                }
                if (matched) {
                    continue;
                }
            }
        }

        plain.append(ch);
        ++i;
    }

    flushPlain();
}

InlineStyle styleFromCharFormat(const QTextCharFormat &fmt) {
    InlineStyle style;
    style.bold = fmt.fontWeight() >= QFont::Bold;
    style.italic = fmt.fontItalic();
    style.strike = fmt.fontStrikeOut();
    style.code = fmt.boolProperty(kPropInlineCode);
    style.linkUrl = fmt.stringProperty(kPropLinkUrl);
    if (style.linkUrl.isEmpty() && fmt.isAnchor()) {
        style.linkUrl = fmt.anchorHref();
    }
    return style;
}

QString wrapInlineCode(const QString &code) {
    qsizetype maxRun = 0;
    qsizetype cur = 0;
    for (const QChar ch : code) {
        if (ch == QLatin1Char('`')) {
            ++cur;
            maxRun = std::max(maxRun, cur);
        } else {
            cur = 0;
        }
    }
    const QString fence(maxRun + 1, QLatin1Char('`'));
    const bool needsPad = !code.isEmpty() &&
                          (code.startsWith(QLatin1Char('`')) || code.endsWith(QLatin1Char('`')) ||
                           (code.startsWith(QLatin1Char(' ')) && code.endsWith(QLatin1Char(' '))));
    if (needsPad) {
        return fence + QLatin1Char(' ') + code + QLatin1Char(' ') + fence;
    }
    return fence + code + fence;
}

QString formatInlineRunMarkdown(const QString &text, const InlineStyle &style) {
    if (text.isEmpty()) {
        return {};
    }
    QString inner;
    if (style.code) {
        inner = wrapInlineCode(text);
    } else {
        inner = text;
        if (style.strike) {
            inner = QStringLiteral("~~%1~~").arg(inner);
        }
        if (style.bold && style.italic) {
            inner = QStringLiteral("***%1***").arg(inner);
        } else if (style.bold) {
            inner = QStringLiteral("**%1**").arg(inner);
        } else if (style.italic) {
            inner = QStringLiteral("*%1*").arg(inner);
        }
    }
    return inner;
}

QString serializeRunsToMarkdown(const std::vector<InlineRun> &runs) {
    QString out;
    std::size_t i = 0;
    while (i < runs.size()) {
        const QString &linkUrl = runs[i].style.linkUrl;
        if (linkUrl.isEmpty()) {
            out.append(formatInlineRunMarkdown(runs[i].text, runs[i].style));
            ++i;
            continue;
        }
        // Group adjacent runs sharing the same link URL into one [label](url).
        QString label;
        while (i < runs.size() && runs[i].style.linkUrl == linkUrl) {
            InlineStyle innerStyle = runs[i].style;
            innerStyle.linkUrl.clear();
            label.append(formatInlineRunMarkdown(runs[i].text, innerStyle));
            ++i;
        }
        out.append(QStringLiteral("[%1](%2)").arg(label, linkUrl));
    }
    return out;
}

QTextCharFormat makeCharFormat(
    const InlineStyle &style,
    const QColor &linkColor,
    const QColor &codeBgColor,
    const QString &codeFontFamily,
    qreal baseFontSize,
    int headingLevel) {
    QTextCharFormat fmt;
    qreal pointSize = baseFontSize;
    if (headingLevel > 0) {
        static constexpr qreal kHeadingScale[6] = {1.75, 1.45, 1.25, 1.12, 1.0, 0.95};
        pointSize = baseFontSize * kHeadingScale[std::clamp(headingLevel, 1, 6) - 1];
        fmt.setFontWeight(QFont::DemiBold);
    }
    if (pointSize > 0.0) {
        fmt.setFontPointSize(pointSize);
    }
    if (style.bold) {
        fmt.setFontWeight(QFont::Bold);
    }
    if (style.italic) {
        fmt.setFontItalic(true);
    }
    if (style.strike) {
        fmt.setFontStrikeOut(true);
    }
    if (style.code) {
        fmt.setProperty(kPropInlineCode, true);
        if (!codeFontFamily.isEmpty()) {
            fmt.setFontFamilies({codeFontFamily});
        }
        if (codeBgColor.isValid()) {
            fmt.setBackground(codeBgColor);
        }
    }
    if (!style.linkUrl.isEmpty()) {
        fmt.setProperty(kPropLinkUrl, style.linkUrl);
        fmt.setAnchor(true);
        fmt.setAnchorHref(style.linkUrl);
        fmt.setFontUnderline(true);
        if (linkColor.isValid()) {
            fmt.setForeground(linkColor);
        }
    }
    return fmt;
}

int clampedDocPos(const QTextDocument *doc, int pos) {
    if (doc == nullptr) {
        return 0;
    }
    const int maxPos = std::max(0, doc->characterCount() - 1);
    return std::clamp(pos, 0, maxPos);
}

}  // namespace

BlockRichTextHelper::BlockRichTextHelper(QObject *parent) : QObject(parent) {}

BlockRichTextHelper::~BlockRichTextHelper() {
    disconnect(m_contentsChangedConnection);
}

void BlockRichTextHelper::setDocument(QQuickTextDocument *document) {
    if (m_document == document) {
        return;
    }
    m_document = document;
    attachTextDocument(document != nullptr ? document->textDocument() : nullptr);
    emit documentChanged();
}

void BlockRichTextHelper::setTextDocument(QTextDocument *textDocument) {
    if (m_document != nullptr && m_document->textDocument() != textDocument) {
        m_document = nullptr;
        emit documentChanged();
    }
    attachTextDocument(textDocument);
}

void BlockRichTextHelper::attachTextDocument(QTextDocument *textDocument) {
    if (m_textDocument == textDocument) {
        return;
    }
    disconnect(m_contentsChangedConnection);
    m_textDocument = textDocument;
    if (m_textDocument != nullptr) {
        m_contentsChangedConnection = connect(
            m_textDocument,
            &QTextDocument::contentsChanged,
            this,
            [this]() {
                if (m_loading) {
                    return;
                }
                refreshFormatState();
                if (!m_internalEdit) {
                    emit markdownEdited(toMarkdown());
                }
            });
    }
    refreshFormatState();
}

void BlockRichTextHelper::setBlockKind(const QString &blockKind) {
    if (m_blockKind == blockKind) {
        return;
    }
    m_blockKind = blockKind;
    emit blockKindChanged();
}

void BlockRichTextHelper::setHeadingLevel(int headingLevel) {
    const int clamped = std::clamp(headingLevel, 0, 6);
    if (m_headingLevel == clamped) {
        return;
    }
    m_headingLevel = clamped;
    emit headingLevelChanged();
}

void BlockRichTextHelper::setListType(const QString &listType) {
    if (m_listType == listType) {
        return;
    }
    m_listType = listType;
    emit listTypeChanged();
}

void BlockRichTextHelper::setDarkTheme(bool darkTheme) {
    if (m_darkTheme == darkTheme) {
        return;
    }
    m_darkTheme = darkTheme;
    restyleDocumentFormats();
    emit styleChanged();
}

void BlockRichTextHelper::setLinkColor(const QColor &linkColor) {
    if (m_linkColor == linkColor) {
        return;
    }
    m_linkColor = linkColor;
    restyleDocumentFormats();
    emit styleChanged();
}

void BlockRichTextHelper::setCodeBgColor(const QColor &codeBgColor) {
    if (m_codeBgColor == codeBgColor) {
        return;
    }
    m_codeBgColor = codeBgColor;
    restyleDocumentFormats();
    emit styleChanged();
}

void BlockRichTextHelper::setCodeFontFamily(const QString &codeFontFamily) {
    if (m_codeFontFamily == codeFontFamily) {
        return;
    }
    m_codeFontFamily = codeFontFamily;
    restyleDocumentFormats();
    emit styleChanged();
}

void BlockRichTextHelper::setBaseFontSize(qreal baseFontSize) {
    if (qFuzzyCompare(m_baseFontSize, baseFontSize)) {
        return;
    }
    m_baseFontSize = baseFontSize;
    restyleDocumentFormats();
    emit styleChanged();
}

void BlockRichTextHelper::setCursorPosition(int cursorPosition) {
    const int clamped = std::max(0, cursorPosition);
    if (m_cursorPosition == clamped) {
        return;
    }
    m_cursorPosition = clamped;
    refreshFormatState();
    emit cursorPositionChanged();
}

void BlockRichTextHelper::setSelectionStart(int selectionStart) {
    const int clamped = std::max(0, selectionStart);
    if (m_selectionStart == clamped) {
        return;
    }
    m_selectionStart = clamped;
    refreshFormatState();
    emit selectionChanged();
}

void BlockRichTextHelper::setSelectionEnd(int selectionEnd) {
    const int clamped = std::max(0, selectionEnd);
    if (m_selectionEnd == clamped) {
        return;
    }
    m_selectionEnd = clamped;
    refreshFormatState();
    emit selectionChanged();
}

std::pair<int, int> BlockRichTextHelper::activeRange() const {
    if (m_textDocument == nullptr) {
        return {0, 0};
    }
    const int s = clampedDocPos(m_textDocument, m_selectionStart);
    const int e = clampedDocPos(m_textDocument, m_selectionEnd);
    if (s != e) {
        return {std::min(s, e), std::max(s, e)};
    }
    const int c = clampedDocPos(m_textDocument, m_cursorPosition);
    return {c, c};
}

std::pair<int, int> BlockRichTextHelper::linkSpanAt(int pos) const {
    if (m_textDocument == nullptr) {
        return {-1, -1};
    }
    const int clamped = clampedDocPos(m_textDocument, pos);
    const QTextBlock block = m_textDocument->findBlock(clamped);
    if (!block.isValid()) {
        return {-1, -1};
    }
    struct FragSpan {
        int start;
        int end;
        QString url;
    };
    std::vector<FragSpan> frags;
    int hitIndex = -1;
    for (auto it = block.begin(); !it.atEnd(); ++it) {
        const QTextFragment frag = it.fragment();
        if (!frag.isValid()) {
            continue;
        }
        const int fStart = frag.position();
        const int fEnd = fStart + frag.length();
        const QString url = styleFromCharFormat(frag.charFormat()).linkUrl;
        const int idx = static_cast<int>(frags.size());
        frags.push_back(FragSpan{fStart, fEnd, url});
        if (hitIndex < 0 && !url.isEmpty() && clamped >= fStart && clamped <= fEnd) {
            hitIndex = idx;
        }
    }
    if (hitIndex < 0) {
        return {-1, -1};
    }
    const QString &targetUrl = frags[static_cast<std::size_t>(hitIndex)].url;
    int spanStart = frags[static_cast<std::size_t>(hitIndex)].start;
    int spanEnd = frags[static_cast<std::size_t>(hitIndex)].end;
    for (int i = hitIndex - 1; i >= 0; --i) {
        const auto &f = frags[static_cast<std::size_t>(i)];
        if (f.url == targetUrl && f.end == spanStart) {
            spanStart = f.start;
        } else {
            break;
        }
    }
    for (std::size_t i = static_cast<std::size_t>(hitIndex) + 1; i < frags.size(); ++i) {
        const auto &f = frags[i];
        if (f.url == targetUrl && f.start == spanEnd) {
            spanEnd = f.end;
        } else {
            break;
        }
    }
    return {spanStart, spanEnd};
}

void BlockRichTextHelper::refreshFormatState() {
    bool nextBold = false;
    bool nextItalic = false;
    bool nextStrike = false;
    bool nextCode = false;
    QString nextLink;

    if (m_textDocument != nullptr) {
        const auto [lo, hi] = activeRange();
        if (lo < hi) {
            QTextCursor cursor(m_textDocument);
            nextBold = true;
            nextItalic = true;
            nextStrike = true;
            nextCode = true;
            bool first = true;
            for (int p = lo; p < hi; ++p) {
                cursor.setPosition(p + 1);
                const InlineStyle st = styleFromCharFormat(cursor.charFormat());
                nextBold = nextBold && st.bold;
                nextItalic = nextItalic && st.italic;
                nextStrike = nextStrike && st.strike;
                nextCode = nextCode && st.code;
                if (first) {
                    nextLink = st.linkUrl;
                    first = false;
                } else if (nextLink != st.linkUrl) {
                    nextLink.clear();
                }
            }
        } else if (m_textDocument->characterCount() > 1) {
            QTextCursor cursor(m_textDocument);
            const int probe = (lo > 0) ? lo : 1;
            cursor.setPosition(std::min(probe, m_textDocument->characterCount() - 1));
            const InlineStyle st = styleFromCharFormat(cursor.charFormat());
            nextBold = st.bold;
            nextItalic = st.italic;
            nextStrike = st.strike;
            nextCode = st.code;
            nextLink = st.linkUrl;
        }
    }

    if (m_bold != nextBold || m_italic != nextItalic || m_strikethrough != nextStrike ||
        m_inlineCode != nextCode || m_linkUrl != nextLink) {
        m_bold = nextBold;
        m_italic = nextItalic;
        m_strikethrough = nextStrike;
        m_inlineCode = nextCode;
        m_linkUrl = nextLink;
        emit formatStateChanged();
    }
}

void BlockRichTextHelper::restyleDocumentFormats() {
    if (m_textDocument == nullptr || m_loading) {
        return;
    }
    const bool prevInternal = m_internalEdit;
    m_internalEdit = true;
    QTextCursor cursor(m_textDocument);
    cursor.beginEditBlock();
    for (QTextBlock block = m_textDocument->begin(); block.isValid(); block = block.next()) {
        for (auto it = block.begin(); !it.atEnd(); ++it) {
            const QTextFragment frag = it.fragment();
            if (!frag.isValid()) {
                continue;
            }
            const InlineStyle st = styleFromCharFormat(frag.charFormat());
            const QTextCharFormat updated = makeCharFormat(
                st,
                m_linkColor,
                m_codeBgColor,
                m_codeFontFamily,
                m_baseFontSize,
                m_blockKind == QLatin1StringView("heading") ? m_headingLevel : 0);
            cursor.setPosition(frag.position());
            cursor.setPosition(frag.position() + frag.length(), QTextCursor::KeepAnchor);
            cursor.setCharFormat(updated);
        }
    }
    cursor.endEditBlock();
    m_internalEdit = prevInternal;
}

void BlockRichTextHelper::loadFromMarkdown(const QString &blockMarkdown) {
    if (m_textDocument == nullptr) {
        return;
    }

    QString normalized = blockMarkdown;
    normalized.replace(QLatin1StringView("\r\n"), QLatin1StringView("\n"));
    normalized.replace(QLatin1Char('\r'), QLatin1Char('\n'));

    const QStringList lines = normalized.split(QLatin1Char('\n'));

    QString detectedKind = QStringLiteral("paragraph");
    int detectedHeadingLevel = 0;
    QString detectedListType;

    struct ParsedLine {
        QString inlineSource;
        QTextBlockFormat blockFormat;
    };
    std::vector<ParsedLine> parsedLines;

    // 1. Check heading (ATX or Setext).
    static const QRegularExpression kAtxHeading(
        QStringLiteral(R"(^ {0,3}(#{1,6})(?:[ \t]+(.*?))?(?:[ \t]+#+[ \t]*)?$)"));
    static const QRegularExpression kSetextHeading(QStringLiteral(R"(^ {0,3}(=+|-+)[ \t]*$)"));
    static const QRegularExpression kQuoteLine(QStringLiteral(R"(^ {0,3}((?:>[ \t]?)+)(.*)$)"));
    static const QRegularExpression kListLine(
        QStringLiteral(R"(^([ \t]*)(?:([-*+])|(\d{1,9})[.)])(?:[ \t]+\[([ xX])\])?(?:[ \t]+(.*)|[ \t]*)$)"));

    if (lines.size() == 2 && !lines.at(0).trimmed().isEmpty() &&
        kSetextHeading.match(lines.at(1)).hasMatch()) {
        detectedKind = QStringLiteral("heading");
        detectedHeadingLevel = lines.at(1).trimmed().startsWith(QLatin1Char('=')) ? 1 : 2;
        QTextBlockFormat bf;
        bf.setProperty(kPropHeadingLevel, detectedHeadingLevel);
        parsedLines.push_back(ParsedLine{lines.at(0).trimmed(), bf});
    } else if (lines.size() == 1 && kAtxHeading.match(lines.at(0)).hasMatch()) {
        const auto m = kAtxHeading.match(lines.at(0));
        detectedKind = QStringLiteral("heading");
        detectedHeadingLevel = static_cast<int>(m.capturedLength(1));
        QTextBlockFormat bf;
        bf.setProperty(kPropHeadingLevel, detectedHeadingLevel);
        parsedLines.push_back(ParsedLine{m.captured(2), bf});
    } else if (!lines.isEmpty() && kQuoteLine.match(lines.at(0)).hasMatch()) {
        detectedKind = QStringLiteral("quote");
        for (const QString &line : lines) {
            const auto m = kQuoteLine.match(line);
            QTextBlockFormat bf;
            if (m.hasMatch()) {
                const int depth = static_cast<int>(m.captured(1).count(QLatin1Char('>')));
                bf.setProperty(kPropQuoteDepth, std::max(1, depth));
                bf.setLeftMargin(static_cast<qreal>(std::max(1, depth)) * 12.0);
                parsedLines.push_back(ParsedLine{m.captured(2), bf});
            } else {
                bf.setProperty(kPropQuoteDepth, 1);
                bf.setLeftMargin(12.0);
                parsedLines.push_back(ParsedLine{line, bf});
            }
        }
    } else if (!lines.isEmpty() && kListLine.match(lines.at(0)).hasMatch()) {
        detectedKind = QStringLiteral("list");
        for (const QString &line : lines) {
            const auto m = kListLine.match(line);
            QTextBlockFormat bf;
            if (m.hasMatch()) {
                const QString indentStr = m.captured(1);
                int spaces = 0;
                for (const QChar c : indentStr) {
                    spaces += (c == QLatin1Char('\t')) ? 2 : 1;
                }
                const int indentLevel = spaces / 2;
                bf.setProperty(kPropListIndent, indentLevel);
                bf.setLeftMargin(static_cast<qreal>(indentLevel) * 16.0);

                const QString checkStr = m.captured(4);
                const QString numStr = m.captured(3);
                if (!checkStr.isEmpty()) {
                    bf.setProperty(kPropListMarker, QStringLiteral("check"));
                    bf.setProperty(
                        kPropTaskChecked,
                        checkStr.compare(QLatin1StringView("x"), Qt::CaseInsensitive) == 0);
                    if (detectedListType.isEmpty()) {
                        detectedListType = QStringLiteral("check");
                    }
                } else if (!numStr.isEmpty()) {
                    bf.setProperty(kPropListMarker, QStringLiteral("numbered"));
                    bf.setProperty(kPropListNumber, numStr.toInt());
                    if (detectedListType.isEmpty()) {
                        detectedListType = QStringLiteral("numbered");
                    }
                } else {
                    bf.setProperty(kPropListMarker, QStringLiteral("bullet"));
                    if (detectedListType.isEmpty()) {
                        detectedListType = QStringLiteral("bullet");
                    }
                }
                parsedLines.push_back(ParsedLine{m.captured(5), bf});
            } else {
                bf.setProperty(
                    kPropListMarker,
                    detectedListType.isEmpty() ? QStringLiteral("bullet") : detectedListType);
                bf.setProperty(kPropListIndent, 0);
                parsedLines.push_back(ParsedLine{line, bf});
            }
        }
    } else {
        detectedKind = QStringLiteral("paragraph");
        for (const QString &line : lines) {
            parsedLines.push_back(ParsedLine{line, QTextBlockFormat{}});
        }
    }

    setBlockKind(detectedKind);
    setHeadingLevel(detectedHeadingLevel);
    setListType(detectedListType);

    m_loading = true;
    m_textDocument->clear();
    QTextCursor cursor(m_textDocument);
    cursor.beginEditBlock();

    const InlineStyle emptyStyle{};
    const QTextCharFormat defaultFmt = makeCharFormat(
        emptyStyle,
        m_linkColor,
        m_codeBgColor,
        m_codeFontFamily,
        m_baseFontSize,
        detectedKind == QLatin1StringView("heading") ? detectedHeadingLevel : 0);

    for (std::size_t idx = 0; idx < parsedLines.size(); ++idx) {
        if (idx > 0) {
            cursor.insertBlock(parsedLines[idx].blockFormat, defaultFmt);
        } else {
            cursor.setBlockFormat(parsedLines[idx].blockFormat);
            cursor.setCharFormat(defaultFmt);
        }

        std::vector<InlineRun> runs;
        parseInlineMarkdownImpl(parsedLines[idx].inlineSource, emptyStyle, runs, 0);
        for (const InlineRun &run : runs) {
            const QTextCharFormat fmt = makeCharFormat(
                run.style,
                m_linkColor,
                m_codeBgColor,
                m_codeFontFamily,
                m_baseFontSize,
                detectedKind == QLatin1StringView("heading") ? detectedHeadingLevel : 0);
            cursor.insertText(run.text, fmt);
        }
    }

    cursor.endEditBlock();
    m_loading = false;
    refreshFormatState();
}

QString BlockRichTextHelper::escapeParagraphBlockStart(const QString &line) {
    // Mirrors BLOCK_START in documentTransformers.ts:
    // ^( {0,3}(?:\d{1,9})?)(#(?=#{0,5}(?:[ \t]|$))|>|[-+](?=[ \t]|$)|(?<=\d)[.)](?=[ \t]|$)|-(?=[ \t]*-[ \t]*-[-\t ]*$)|=(?==*[ \t]*$))
    static const QRegularExpression kBlockStart(QStringLiteral(
        R"(^( {0,3}(?:\d{1,9})?)(#(?=#{0,5}(?:[ \t]|$))|>|[-+](?=[ \t]|$)|(?<=\d)[.)](?=[ \t]|$)|-(?=[ \t]*-[ \t]*-[-\t ]*$)|=(?==*[ \t]*$)))"));
    const auto m = kBlockStart.match(line);
    if (!m.hasMatch()) {
        return line;
    }
    QString out = line;
    out.insert(m.capturedStart(2), QLatin1Char('\\'));
    return out;
}

QString BlockRichTextHelper::serializeBlockLine(
    const QTextBlock &block,
    int sliceStart,
    int sliceEnd,
    int &runningNumber) const {
    const int bStart = block.position();
    const int bLen = block.length() - 1;  // exclude trailing paragraph separator
    const int effStart = std::max(bStart, sliceStart);
    const int effEnd = std::min(bStart + bLen, sliceEnd);

    std::vector<InlineRun> runs;
    if (effStart < effEnd) {
        for (auto it = block.begin(); !it.atEnd(); ++it) {
            const QTextFragment frag = it.fragment();
            if (!frag.isValid()) {
                continue;
            }
            const int fStart = frag.position();
            const int fEnd = fStart + frag.length();
            const int lo = std::max(fStart, effStart);
            const int hi = std::min(fEnd, effEnd);
            if (lo >= hi) {
                continue;
            }
            const QString piece = frag.text().mid(lo - fStart, hi - lo);
            appendInlineRun(runs, piece, styleFromCharFormat(frag.charFormat()));
        }
    }

    QString inlineMd = serializeRunsToMarkdown(runs);
    const QTextBlockFormat bf = block.blockFormat();

    if (m_blockKind == QLatin1StringView("heading")) {
        const int propLevel = bf.intProperty(kPropHeadingLevel);
        const int level = std::clamp(
            propLevel > 0 ? propLevel : (m_headingLevel > 0 ? m_headingLevel : 1),
            1,
            6);
        return QString(level, QLatin1Char('#')) + QLatin1Char(' ') + inlineMd;
    }

    if (m_blockKind == QLatin1StringView("quote")) {
        const int depth = std::max(1, bf.intProperty(kPropQuoteDepth));
        const QString prefix(depth, QLatin1Char('>'));
        return inlineMd.isEmpty() ? prefix : prefix + QLatin1Char(' ') + inlineMd;
    }

    if (m_blockKind == QLatin1StringView("list")) {
        const int indent = std::max(0, bf.intProperty(kPropListIndent));
        const QString indentStr(static_cast<qsizetype>(indent) * 2, QLatin1Char(' '));
        QString marker = bf.stringProperty(kPropListMarker);
        if (marker.isEmpty()) {
            marker = m_listType.isEmpty() ? QStringLiteral("bullet") : m_listType;
        }
        if (marker == QLatin1StringView("check")) {
            const bool checked = bf.boolProperty(kPropTaskChecked);
            return indentStr + QStringLiteral("- [%1] ").arg(checked ? QStringLiteral("x") : QStringLiteral(" ")) + inlineMd;
        }
        if (marker == QLatin1StringView("numbered")) {
            const int explicitNum = bf.intProperty(kPropListNumber);
            const int num = (runningNumber == 0 && explicitNum > 0) ? explicitNum : (runningNumber + 1);
            runningNumber = num;
            return indentStr + QString::number(num) + QStringLiteral(". ") + inlineMd;
        }
        return indentStr + QStringLiteral("- ") + inlineMd;
    }

    // Paragraph: escape lines that start like block syntax unless slicing mid-line.
    if (effStart == bStart) {
        return escapeParagraphBlockStart(inlineMd);
    }
    return inlineMd;
}

QString BlockRichTextHelper::serializeRange(int fromPos, int toPos, bool includePrefix) const {
    if (m_textDocument == nullptr) {
        return {};
    }
    const int maxPos = std::max(0, m_textDocument->characterCount() - 1);
    const int lo = std::clamp(fromPos, 0, maxPos);
    const int hi = std::clamp(toPos, lo, maxPos);

    QStringList lines;
    int runningNumber = 0;
    const QTextBlock firstBlock = m_textDocument->findBlock(lo);
    const QTextBlock lastBlock = m_textDocument->findBlock(hi);

    for (QTextBlock block = firstBlock; block.isValid(); block = block.next()) {
        if (includePrefix) {
            lines.append(serializeBlockLine(block, lo, hi, runningNumber));
        } else {
            const int bStart = block.position();
            const int bEnd = bStart + block.length() - 1;
            const int effStart = std::max(bStart, lo);
            const int effEnd = std::min(bEnd, hi);
            std::vector<InlineRun> runs;
            for (auto it = block.begin(); !it.atEnd(); ++it) {
                const QTextFragment frag = it.fragment();
                if (!frag.isValid()) {
                    continue;
                }
                const int fStart = frag.position();
                const int fEnd = fStart + frag.length();
                const int s = std::max(fStart, effStart);
                const int e = std::min(fEnd, effEnd);
                if (s < e) {
                    appendInlineRun(
                        runs,
                        frag.text().mid(s - fStart, e - s),
                        styleFromCharFormat(frag.charFormat()));
                }
            }
            lines.append(escapeParagraphBlockStart(serializeRunsToMarkdown(runs)));
        }
        if (block == lastBlock) {
            break;
        }
    }
    return lines.join(QLatin1Char('\n'));
}

QString BlockRichTextHelper::toMarkdown() const {
    if (m_textDocument == nullptr) {
        return {};
    }
    const int maxPos = std::max(0, m_textDocument->characterCount() - 1);
    return serializeRange(0, maxPos, true);
}

void BlockRichTextHelper::toggleBold() {
    if (m_textDocument == nullptr) {
        return;
    }
    const auto [lo, hi] = activeRange();
    const bool enable = !m_bold;
    if (lo < hi) {
        m_internalEdit = true;
        QTextCursor cursor(m_textDocument);
        cursor.beginEditBlock();
        cursor.setPosition(lo);
        cursor.setPosition(hi, QTextCursor::KeepAnchor);
        QTextCharFormat fmt;
        fmt.setFontWeight(enable ? QFont::Bold : QFont::Normal);
        cursor.mergeCharFormat(fmt);
        cursor.endEditBlock();
        m_internalEdit = false;
        refreshFormatState();
        emit markdownEdited(toMarkdown());
    } else {
        m_bold = enable;
        emit formatStateChanged();
    }
}

void BlockRichTextHelper::toggleItalic() {
    if (m_textDocument == nullptr) {
        return;
    }
    const auto [lo, hi] = activeRange();
    const bool enable = !m_italic;
    if (lo < hi) {
        m_internalEdit = true;
        QTextCursor cursor(m_textDocument);
        cursor.beginEditBlock();
        cursor.setPosition(lo);
        cursor.setPosition(hi, QTextCursor::KeepAnchor);
        QTextCharFormat fmt;
        fmt.setFontItalic(enable);
        cursor.mergeCharFormat(fmt);
        cursor.endEditBlock();
        m_internalEdit = false;
        refreshFormatState();
        emit markdownEdited(toMarkdown());
    } else {
        m_italic = enable;
        emit formatStateChanged();
    }
}

void BlockRichTextHelper::toggleStrikethrough() {
    if (m_textDocument == nullptr) {
        return;
    }
    const auto [lo, hi] = activeRange();
    const bool enable = !m_strikethrough;
    if (lo < hi) {
        m_internalEdit = true;
        QTextCursor cursor(m_textDocument);
        cursor.beginEditBlock();
        cursor.setPosition(lo);
        cursor.setPosition(hi, QTextCursor::KeepAnchor);
        QTextCharFormat fmt;
        fmt.setFontStrikeOut(enable);
        cursor.mergeCharFormat(fmt);
        cursor.endEditBlock();
        m_internalEdit = false;
        refreshFormatState();
        emit markdownEdited(toMarkdown());
    } else {
        m_strikethrough = enable;
        emit formatStateChanged();
    }
}

void BlockRichTextHelper::toggleInlineCode() {
    if (m_textDocument == nullptr) {
        return;
    }
    const auto [lo, hi] = activeRange();
    const bool enable = !m_inlineCode;
    if (lo < hi) {
        m_internalEdit = true;
        QTextCursor cursor(m_textDocument);
        cursor.beginEditBlock();
        cursor.setPosition(lo);
        cursor.setPosition(hi, QTextCursor::KeepAnchor);
        QTextCharFormat fmt;
        if (enable) {
            fmt.setProperty(kPropInlineCode, true);
            if (!m_codeFontFamily.isEmpty()) {
                fmt.setFontFamilies({m_codeFontFamily});
            }
            if (m_codeBgColor.isValid()) {
                fmt.setBackground(m_codeBgColor);
            }
        } else {
            fmt.setProperty(kPropInlineCode, false);
            fmt.clearProperty(QTextFormat::FontFamilies);
            fmt.clearBackground();
        }
        cursor.mergeCharFormat(fmt);
        cursor.endEditBlock();
        m_internalEdit = false;
        refreshFormatState();
        emit markdownEdited(toMarkdown());
    } else {
        m_inlineCode = enable;
        emit formatStateChanged();
    }
}

void BlockRichTextHelper::setLink(const QString &url) {
    if (m_textDocument == nullptr) {
        return;
    }
    const QString trimmed = url.trimmed();
    if (trimmed.isEmpty()) {
        removeLink();
        return;
    }
    auto [lo, hi] = activeRange();
    if (lo == hi) {
        const auto span = linkSpanAt(lo);
        if (span.first >= 0 && span.second > span.first) {
            lo = span.first;
            hi = span.second;
        }
    }
    if (lo >= hi) {
        return;
    }

    m_internalEdit = true;
    QTextCursor cursor(m_textDocument);
    cursor.beginEditBlock();
    cursor.setPosition(lo);
    cursor.setPosition(hi, QTextCursor::KeepAnchor);
    QTextCharFormat fmt;
    fmt.setProperty(kPropLinkUrl, trimmed);
    fmt.setAnchor(true);
    fmt.setAnchorHref(trimmed);
    fmt.setFontUnderline(true);
    if (m_linkColor.isValid()) {
        fmt.setForeground(m_linkColor);
    }
    cursor.mergeCharFormat(fmt);
    cursor.endEditBlock();
    m_internalEdit = false;
    refreshFormatState();
    emit markdownEdited(toMarkdown());
}

void BlockRichTextHelper::removeLink() {
    if (m_textDocument == nullptr) {
        return;
    }
    auto [lo, hi] = activeRange();
    if (lo == hi) {
        const auto span = linkSpanAt(lo);
        if (span.first >= 0 && span.second > span.first) {
            lo = span.first;
            hi = span.second;
        }
    }
    if (lo >= hi) {
        return;
    }

    m_internalEdit = true;
    QTextCursor cursor(m_textDocument);
    cursor.beginEditBlock();
    cursor.setPosition(lo);
    cursor.setPosition(hi, QTextCursor::KeepAnchor);
    QTextCharFormat fmt;
    fmt.setProperty(kPropLinkUrl, QString());
    fmt.setAnchor(false);
    fmt.setAnchorHref(QString());
    fmt.setFontUnderline(false);
    fmt.clearForeground();
    cursor.mergeCharFormat(fmt);
    cursor.endEditBlock();
    m_internalEdit = false;
    refreshFormatState();
    emit markdownEdited(toMarkdown());
}

bool BlockRichTextHelper::checkMarkdownShortcut() {
    if (m_textDocument == nullptr || m_loading) {
        return false;
    }
    const int pos = clampedDocPos(m_textDocument, m_cursorPosition);
    const QTextBlock block = m_textDocument->findBlock(pos);
    if (!block.isValid()) {
        return false;
    }
    const QString text = block.text();
    const int offsetInBlock = pos - block.position();
    const QString beforeCaret = text.left(offsetInBlock);
    const QString afterCaret = text.mid(offsetInBlock);

    auto removePrefixAndEmit = [&](int prefixLen, const QString &kind, int level, const QString &payload) {
        m_internalEdit = true;
        QTextCursor cursor(m_textDocument);
        cursor.beginEditBlock();
        cursor.setPosition(block.position());
        cursor.setPosition(block.position() + prefixLen, QTextCursor::KeepAnchor);
        cursor.removeSelectedText();
        cursor.endEditBlock();
        m_internalEdit = false;
        emit blockTransformRequested(kind, level, payload);
        return true;
    };

    // Only apply block-prefix shortcuts on the first block of a paragraph.
    if (m_blockKind == QLatin1StringView("paragraph") && block.blockNumber() == 0) {
        // Heading: # .. ###### followed by space.
        static const QRegularExpression kHeadingShortcut(QStringLiteral(R"(^(#{1,6}) $)"));
        if (const auto m = kHeadingShortcut.match(beforeCaret); m.hasMatch()) {
            const int level = static_cast<int>(m.capturedLength(1));
            return removePrefixAndEmit(
                static_cast<int>(beforeCaret.size()),
                QStringLiteral("heading"),
                level,
                afterCaret);
        }

        // Blockquote: "> "
        if (beforeCaret == QLatin1StringView("> ")) {
            return removePrefixAndEmit(2, QStringLiteral("quote"), 0, afterCaret);
        }

        // Task list: "- [ ] " or "- [x] " / "- [X] "
        if (beforeCaret == QLatin1StringView("- [ ] ")) {
            return removePrefixAndEmit(
                6,
                QStringLiteral("list"),
                0,
                QStringLiteral("check:0:%1").arg(afterCaret));
        }
        if (beforeCaret == QLatin1StringView("- [x] ") ||
            beforeCaret == QLatin1StringView("- [X] ")) {
            return removePrefixAndEmit(
                6,
                QStringLiteral("list"),
                0,
                QStringLiteral("check:1:%1").arg(afterCaret));
        }

        // Bullet list: "- " or "* "
        if (beforeCaret == QLatin1StringView("- ") || beforeCaret == QLatin1StringView("* ")) {
            return removePrefixAndEmit(
                2,
                QStringLiteral("list"),
                0,
                QStringLiteral("bullet:%1").arg(afterCaret));
        }

        // Numbered list: "1. "
        if (beforeCaret == QLatin1StringView("1. ")) {
            return removePrefixAndEmit(
                3,
                QStringLiteral("list"),
                0,
                QStringLiteral("numbered:%1").arg(afterCaret));
        }

        // Horizontal rule: --- / *** / ___
        static const QRegularExpression kRuleShortcut(QStringLiteral(R"(^(?:-{3,}|\*{3,}|_{3,})$)"));
        if (afterCaret.isEmpty() && kRuleShortcut.match(beforeCaret).hasMatch()) {
            return removePrefixAndEmit(
                static_cast<int>(beforeCaret.size()),
                QStringLiteral("rule"),
                0,
                QString());
        }

        // Code fence: ``` or ```lang
        static const QRegularExpression kFenceShortcut(QStringLiteral(R"(^```([A-Za-z0-9_+-]*)$)"));
        if (afterCaret.isEmpty()) {
            if (const auto m = kFenceShortcut.match(beforeCaret); m.hasMatch()) {
                return removePrefixAndEmit(
                    static_cast<int>(beforeCaret.size()),
                    QStringLiteral("fence"),
                    0,
                    m.captured(1));
            }
        }

        // Standalone image/embed shortcut: ![alt](src) or ![alt](src "title")
        static const QRegularExpression kEmbedShortcut(
            QStringLiteral(R"RE(^!\[((?:\\.|[^\]\\])*)\]\(([^()\s]+)(?:\s+"([^"]*)")?\)$)RE"));
        if (afterCaret.isEmpty() && kEmbedShortcut.match(beforeCaret).hasMatch()) {
            const QString rawMatch = beforeCaret;
            return removePrefixAndEmit(
                static_cast<int>(beforeCaret.size()),
                QStringLiteral("embed"),
                0,
                rawMatch);
        }
    }

    return false;
}

bool BlockRichTextHelper::isOnFirstVisualLine() const {
    if (m_textDocument == nullptr) {
        return true;
    }
    const int pos = clampedDocPos(m_textDocument, m_cursorPosition);
    const QTextBlock block = m_textDocument->findBlock(pos);
    if (!block.isValid() || block.blockNumber() != 0) {
        return false;
    }
    if (const QTextLayout *layout = block.layout(); layout != nullptr && layout->lineCount() > 0) {
        const QTextLine line = layout->lineForTextPosition(pos - block.position());
        if (line.isValid()) {
            return line.lineNumber() == 0;
        }
    }
    return true;
}

bool BlockRichTextHelper::isOnLastVisualLine() const {
    if (m_textDocument == nullptr) {
        return true;
    }
    const int pos = clampedDocPos(m_textDocument, m_cursorPosition);
    const QTextBlock block = m_textDocument->findBlock(pos);
    if (!block.isValid() || block.blockNumber() != m_textDocument->blockCount() - 1) {
        return false;
    }
    if (const QTextLayout *layout = block.layout(); layout != nullptr && layout->lineCount() > 0) {
        const QTextLine line = layout->lineForTextPosition(pos - block.position());
        if (line.isValid()) {
            return line.lineNumber() == layout->lineCount() - 1;
        }
    }
    return true;
}

SplitResult BlockRichTextHelper::splitAtCursor() const {
    SplitResult result;
    if (m_textDocument == nullptr) {
        return result;
    }
    const int maxPos = std::max(0, m_textDocument->characterCount() - 1);
    const int pos = clampedDocPos(m_textDocument, m_cursorPosition);

    result.before = serializeRange(0, pos, true);
    // For headings split at the end (or mid-heading), the second block becomes a paragraph.
    const bool keepPrefixAfter = (m_blockKind != QLatin1StringView("heading"));
    result.after = serializeRange(pos, maxPos, keepPrefixAfter);
    return result;
}

int BlockRichTextHelper::lineCount() const {
    return m_textDocument != nullptr ? m_textDocument->blockCount() : 0;
}

QString BlockRichTextHelper::lineListMarker(int line) const {
    if (m_textDocument == nullptr || line < 0 || line >= m_textDocument->blockCount()) {
        return {};
    }
    return m_textDocument->findBlockByNumber(line).blockFormat().stringProperty(kPropListMarker);
}

int BlockRichTextHelper::lineListNumber(int line) const {
    if (m_textDocument == nullptr || line < 0 || line >= m_textDocument->blockCount()) {
        return 0;
    }
    return m_textDocument->findBlockByNumber(line).blockFormat().intProperty(kPropListNumber);
}

bool BlockRichTextHelper::lineTaskChecked(int line) const {
    if (m_textDocument == nullptr || line < 0 || line >= m_textDocument->blockCount()) {
        return false;
    }
    return m_textDocument->findBlockByNumber(line).blockFormat().boolProperty(kPropTaskChecked);
}

int BlockRichTextHelper::lineIndent(int line) const {
    if (m_textDocument == nullptr || line < 0 || line >= m_textDocument->blockCount()) {
        return 0;
    }
    return m_textDocument->findBlockByNumber(line).blockFormat().intProperty(kPropListIndent);
}

void BlockRichTextHelper::toggleTaskAtLine(int line) {
    if (m_textDocument == nullptr || line < 0 || line >= m_textDocument->blockCount()) {
        return;
    }
    const QTextBlock block = m_textDocument->findBlockByNumber(line);
    if (block.blockFormat().stringProperty(kPropListMarker) != QLatin1StringView("check")) {
        return;
    }
    const bool nextChecked = !block.blockFormat().boolProperty(kPropTaskChecked);
    m_internalEdit = true;
    QTextCursor cursor(block);
    cursor.beginEditBlock();
    QTextBlockFormat bf = block.blockFormat();
    bf.setProperty(kPropTaskChecked, nextChecked);
    cursor.setBlockFormat(bf);
    cursor.endEditBlock();
    m_internalEdit = false;
    emit markdownEdited(toMarkdown());
}

}  // namespace nt::document_editor
