#include "CodeDocumentHelper.h"

#include <QFont>
#include <QHash>
#include <QRegularExpression>
#include <QSet>
#include <QTextBlock>
#include <QTextCharFormat>
#include <QTextCursor>
#include <algorithm>

namespace {

constexpr QLatin1StringView kIndentUnit("  ");

constexpr int kStateNormal = 0;
constexpr int kStateBlockComment = 1;
constexpr int kStateTemplateString = 2;
constexpr int kStateLuaBlockCommentBase = 10;
constexpr int kStateLuaLongStringBase = 100;
constexpr int kMaxLuaLongEquals = 80;
constexpr int kStateMarkdownFrontmatter = 200;
constexpr int kStateMarkdownBacktickFenceBase = 300;
constexpr int kStateMarkdownTildeFenceBase = 400;
constexpr int kMaxMarkdownFenceLen = 80;
constexpr int kMaxMarkdownInlineDepth = 3;

bool isMarkdownBacktickFenceState(int state) {
    return state >= kStateMarkdownBacktickFenceBase &&
           state <= kStateMarkdownBacktickFenceBase + kMaxMarkdownFenceLen;
}

bool isMarkdownTildeFenceState(int state) {
    return state >= kStateMarkdownTildeFenceBase &&
           state <= kStateMarkdownTildeFenceBase + kMaxMarkdownFenceLen;
}

bool isHorizontalWhitespace(QChar ch) {
    return ch == QLatin1Char(' ') || ch == QLatin1Char('\t');
}

bool isYamlFrontmatterDelimiter(const QString &text, QLatin1StringView marker) {
    if (!text.startsWith(marker)) {
        return false;
    }
    for (qsizetype i = marker.size(); i < text.size(); ++i) {
        if (!isHorizontalWhitespace(text[i])) {
            return false;
        }
    }
    return true;
}

bool parseMarkdownFenceOpen(const QString &text, QChar &fenceChar, int &fenceLen, qsizetype &fenceEnd) {
    qsizetype pos = 0;
    while (pos < text.size() && pos < 3 && text[pos] == QLatin1Char(' ')) {
        ++pos;
    }
    if (pos >= text.size()) {
        return false;
    }
    const QChar ch = text[pos];
    if (ch != QLatin1Char('`') && ch != QLatin1Char('~')) {
        return false;
    }
    qsizetype end = pos;
    while (end < text.size() && text[end] == ch) {
        ++end;
    }
    const qsizetype count = end - pos;
    if (count < 3) {
        return false;
    }
    if (ch == QLatin1Char('`')) {
        for (qsizetype i = end; i < text.size(); ++i) {
            if (text[i] == QLatin1Char('`')) {
                return false;
            }
        }
    }
    fenceChar = ch;
    fenceLen = static_cast<int>(std::min<qsizetype>(count, kMaxMarkdownFenceLen));
    fenceEnd = end;
    return true;
}

bool isMarkdownFenceClose(const QString &text, QChar fenceChar, int minFenceLen) {
    qsizetype pos = 0;
    while (pos < text.size() && pos < 3 && text[pos] == QLatin1Char(' ')) {
        ++pos;
    }
    qsizetype count = 0;
    while (pos < text.size() && text[pos] == fenceChar) {
        ++pos;
        ++count;
    }
    if (count < minFenceLen) {
        return false;
    }
    while (pos < text.size()) {
        if (!isHorizontalWhitespace(text[pos])) {
            return false;
        }
        ++pos;
    }
    return true;
}

bool isMarkdownHorizontalRule(const QString &text) {
    qsizetype pos = 0;
    while (pos < text.size() && pos < 3 && text[pos] == QLatin1Char(' ')) {
        ++pos;
    }
    if (pos >= text.size()) {
        return false;
    }
    const QChar marker = text[pos];
    if (marker != QLatin1Char('-') && marker != QLatin1Char('*') && marker != QLatin1Char('_')) {
        return false;
    }
    int count = 0;
    for (qsizetype i = pos; i < text.size(); ++i) {
        if (text[i] == marker) {
            ++count;
        } else if (!isHorizontalWhitespace(text[i])) {
            return false;
        }
    }
    return count >= 3;
}

bool parseMarkdownAtxHeading(const QString &text, qsizetype &contentStart) {
    qsizetype pos = 0;
    while (pos < text.size() && pos < 3 && text[pos] == QLatin1Char(' ')) {
        ++pos;
    }
    qsizetype hashes = 0;
    while (pos + hashes < text.size() && text[pos + hashes] == QLatin1Char('#')) {
        ++hashes;
    }
    if (hashes < 1 || hashes > 6) {
        return false;
    }
    const qsizetype afterHashes = pos + hashes;
    if (afterHashes < text.size() && !isHorizontalWhitespace(text[afterHashes])) {
        return false;
    }
    contentStart = afterHashes;
    while (contentStart < text.size() && isHorizontalWhitespace(text[contentStart])) {
        ++contentStart;
    }
    return true;
}

bool parseMarkdownBlockquote(const QString &text, qsizetype &contentStart) {
    qsizetype pos = 0;
    while (pos < text.size() && pos < 3 && text[pos] == QLatin1Char(' ')) {
        ++pos;
    }
    if (pos >= text.size() || text[pos] != QLatin1Char('>')) {
        return false;
    }
    while (pos < text.size()) {
        qsizetype spaces = 0;
        while (pos + spaces < text.size() && spaces < 3 && text[pos + spaces] == QLatin1Char(' ')) {
            ++spaces;
        }
        if (pos + spaces < text.size() && text[pos + spaces] == QLatin1Char('>')) {
            pos += spaces + 1;
            if (pos < text.size() && isHorizontalWhitespace(text[pos])) {
                ++pos;
            }
            continue;
        }
        break;
    }
    contentStart = pos;
    return true;
}

struct MarkdownListMatch {
    qsizetype markerStart = 0;
    qsizetype markerLen = 0;
    qsizetype checkboxStart = -1;
    qsizetype checkboxLen = 0;
    qsizetype contentStart = 0;
};

bool parseMarkdownListItem(const QString &text, MarkdownListMatch &out) {
    qsizetype pos = 0;
    while (pos < text.size() && isHorizontalWhitespace(text[pos])) {
        ++pos;
    }
    if (pos >= text.size()) {
        return false;
    }
    qsizetype markerEnd = pos + 1;
    const QChar ch = text[pos];
    if (ch == QLatin1Char('-') || ch == QLatin1Char('*') || ch == QLatin1Char('+')) {
        // Unordered list marker is a single character.
    } else if (ch.isDigit()) {
        qsizetype digits = 0;
        while (pos + digits < text.size() && digits < 9 && text[pos + digits].isDigit()) {
            ++digits;
        }
        if (pos + digits < text.size() &&
            (text[pos + digits] == QLatin1Char('.') || text[pos + digits] == QLatin1Char(')'))) {
            markerEnd = pos + digits + 1;
        } else {
            return false;
        }
    } else {
        return false;
    }

    if (markerEnd < text.size() && !isHorizontalWhitespace(text[markerEnd])) {
        return false;
    }

    out.markerStart = pos;
    out.markerLen = markerEnd - pos;
    out.checkboxStart = -1;
    out.checkboxLen = 0;

    qsizetype afterMarker = markerEnd;
    while (afterMarker < text.size() && isHorizontalWhitespace(text[afterMarker])) {
        ++afterMarker;
    }

    if (afterMarker + 3 <= text.size() && text[afterMarker] == QLatin1Char('[') &&
        text[afterMarker + 2] == QLatin1Char(']') &&
        (text[afterMarker + 1] == QLatin1Char(' ') || text[afterMarker + 1] == QLatin1Char('x') ||
         text[afterMarker + 1] == QLatin1Char('X')) &&
        (afterMarker + 3 == text.size() || isHorizontalWhitespace(text[afterMarker + 3]))) {
        out.checkboxStart = afterMarker;
        out.checkboxLen = 3;
        afterMarker += 3;
        while (afterMarker < text.size() && isHorizontalWhitespace(text[afterMarker])) {
            ++afterMarker;
        }
    }

    out.contentStart = afterMarker;
    return true;
}

qsizetype findClosingBacktickRun(const QString &text, qsizetype from, qsizetype end, qsizetype tickCount) {
    qsizetype j = from;
    while (j < end) {
        if (text[j] == QLatin1Char('`')) {
            qsizetype run = 0;
            while (j + run < end && text[j + run] == QLatin1Char('`')) {
                ++run;
            }
            if (run == tickCount) {
                return j;
            }
            j += run;
            continue;
        }
        ++j;
    }
    return -1;
}

bool findMarkdownLinkOrImage(const QString &text, qsizetype start, qsizetype end,
                             qsizetype &bracketOpen, qsizetype &bracketClose,
                             qsizetype &parenOpen, qsizetype &parenClose) {
    const bool isImage = (text[start] == QLatin1Char('!'));
    bracketOpen = isImage ? start + 1 : start;
    if (bracketOpen >= end || text[bracketOpen] != QLatin1Char('[')) {
        return false;
    }

    int bracketDepth = 0;
    bracketClose = -1;
    for (qsizetype j = bracketOpen + 1; j < end; ++j) {
        if (text[j] == QLatin1Char('\\') && j + 1 < end) {
            ++j;
            continue;
        }
        if (text[j] == QLatin1Char('`')) {
            qsizetype tickRun = 0;
            while (j + tickRun < end && text[j + tickRun] == QLatin1Char('`')) {
                ++tickRun;
            }
            const qsizetype closeTick = findClosingBacktickRun(text, j + tickRun, end, tickRun);
            if (closeTick >= 0) {
                j = closeTick + tickRun - 1;
                continue;
            }
            j += tickRun - 1;
            continue;
        }
        if (text[j] == QLatin1Char('[')) {
            ++bracketDepth;
        } else if (text[j] == QLatin1Char(']')) {
            if (bracketDepth == 0) {
                bracketClose = j;
                break;
            }
            --bracketDepth;
        }
    }
    if (bracketClose < 0 || bracketClose + 1 >= end || text[bracketClose + 1] != QLatin1Char('(')) {
        return false;
    }

    parenOpen = bracketClose + 1;
    int parenDepth = 0;
    parenClose = -1;
    for (qsizetype j = parenOpen + 1; j < end; ++j) {
        if (text[j] == QLatin1Char('\\') && j + 1 < end) {
            ++j;
            continue;
        }
        if (text[j] == QLatin1Char('(')) {
            ++parenDepth;
        } else if (text[j] == QLatin1Char(')')) {
            if (parenDepth == 0) {
                parenClose = j;
                break;
            }
            --parenDepth;
        }
    }
    return parenClose >= 0;
}

qsizetype findMarkdownStrikethroughClose(const QString &text, qsizetype from, qsizetype end) {
    for (qsizetype j = from; j + 1 < end; ++j) {
        if (text[j] == QLatin1Char('\\') && j + 1 < end) {
            ++j;
            continue;
        }
        if (text[j] == QLatin1Char('`')) {
            qsizetype tickRun = 0;
            while (j + tickRun < end && text[j + tickRun] == QLatin1Char('`')) {
                ++tickRun;
            }
            const qsizetype closeTick = findClosingBacktickRun(text, j + tickRun, end, tickRun);
            if (closeTick >= 0) {
                j = closeTick + tickRun - 1;
                continue;
            }
            j += tickRun - 1;
            continue;
        }
        if (text[j] == QLatin1Char('~')) {
            qsizetype run = 0;
            while (j + run < end && text[j + run] == QLatin1Char('~')) {
                ++run;
            }
            if (run == 2 && j > from && !text[j - 1].isSpace()) {
                return j;
            }
            j += run - 1;
        }
    }
    return -1;
}

qsizetype findMarkdownEmphasisClose(const QString &text, qsizetype from, qsizetype end,
                                    QChar delim, qsizetype runLen) {
    for (qsizetype j = from; j < end; ++j) {
        if (text[j] == QLatin1Char('\\') && j + 1 < end) {
            ++j;
            continue;
        }
        if (text[j] == QLatin1Char('`')) {
            qsizetype tickRun = 0;
            while (j + tickRun < end && text[j + tickRun] == QLatin1Char('`')) {
                ++tickRun;
            }
            const qsizetype closeTick = findClosingBacktickRun(text, j + tickRun, end, tickRun);
            if (closeTick >= 0) {
                j = closeTick + tickRun - 1;
                continue;
            }
            j += tickRun - 1;
            continue;
        }
        if (text[j] == delim) {
            qsizetype run = 0;
            while (j + run < end && text[j + run] == delim) {
                ++run;
            }
            if (run >= runLen && j > from && !text[j - 1].isSpace()) {
                const qsizetype closeStart = j + (run - runLen);
                const qsizetype closeEnd = closeStart + runLen;
                if (delim != QLatin1Char('_') || closeEnd >= text.size() || !text[closeEnd].isLetterOrNumber()) {
                    return closeStart;
                }
            }
            j += run - 1;
        }
    }
    return -1;
}

QString luaLongCloser(int eqCount) {
    return QLatin1Char(']') + QString(eqCount, QLatin1Char('=')) + QLatin1Char(']');
}

const QHash<QString, QSet<QString>> &keywordSets() {
    static const QHash<QString, QSet<QString>> sets{
        {QStringLiteral("javascript"),
         {QStringLiteral("as"),         QStringLiteral("async"),      QStringLiteral("await"),
          QStringLiteral("break"),      QStringLiteral("case"),       QStringLiteral("catch"),
          QStringLiteral("class"),      QStringLiteral("const"),      QStringLiteral("continue"),
          QStringLiteral("default"),    QStringLiteral("delete"),     QStringLiteral("do"),
          QStringLiteral("else"),       QStringLiteral("enum"),       QStringLiteral("export"),
          QStringLiteral("extends"),    QStringLiteral("false"),      QStringLiteral("finally"),
          QStringLiteral("for"),        QStringLiteral("from"),       QStringLiteral("function"),
          QStringLiteral("if"),         QStringLiteral("implements"), QStringLiteral("import"),
          QStringLiteral("in"),         QStringLiteral("instanceof"), QStringLiteral("interface"),
          QStringLiteral("let"),        QStringLiteral("new"),        QStringLiteral("null"),
          QStringLiteral("of"),         QStringLiteral("private"),    QStringLiteral("protected"),
          QStringLiteral("public"),     QStringLiteral("readonly"),   QStringLiteral("return"),
          QStringLiteral("static"),     QStringLiteral("super"),      QStringLiteral("switch"),
          QStringLiteral("this"),       QStringLiteral("throw"),      QStringLiteral("true"),
          QStringLiteral("try"),        QStringLiteral("type"),       QStringLiteral("typeof"),
          QStringLiteral("undefined"),  QStringLiteral("var"),        QStringLiteral("void"),
          QStringLiteral("while"),      QStringLiteral("yield")}},
        {QStringLiteral("json"),
         {QStringLiteral("true"), QStringLiteral("false"), QStringLiteral("null")}},
        {QStringLiteral("python"),
         {QStringLiteral("False"),  QStringLiteral("None"),     QStringLiteral("True"),
          QStringLiteral("and"),    QStringLiteral("as"),       QStringLiteral("assert"),
          QStringLiteral("async"),  QStringLiteral("await"),    QStringLiteral("break"),
          QStringLiteral("case"),   QStringLiteral("class"),    QStringLiteral("continue"),
          QStringLiteral("def"),    QStringLiteral("del"),      QStringLiteral("elif"),
          QStringLiteral("else"),   QStringLiteral("except"),   QStringLiteral("finally"),
          QStringLiteral("for"),    QStringLiteral("from"),     QStringLiteral("global"),
          QStringLiteral("if"),     QStringLiteral("import"),   QStringLiteral("in"),
          QStringLiteral("is"),     QStringLiteral("lambda"),   QStringLiteral("match"),
          QStringLiteral("nonlocal"), QStringLiteral("not"),    QStringLiteral("or"),
          QStringLiteral("pass"),   QStringLiteral("raise"),    QStringLiteral("return"),
          QStringLiteral("self"),   QStringLiteral("try"),      QStringLiteral("while"),
          QStringLiteral("with"),   QStringLiteral("yield")}},
        {QStringLiteral("cpp"),
         {QStringLiteral("auto"),       QStringLiteral("bool"),       QStringLiteral("break"),
          QStringLiteral("case"),       QStringLiteral("catch"),      QStringLiteral("char"),
          QStringLiteral("class"),      QStringLiteral("const"),      QStringLiteral("consteval"),
          QStringLiteral("constexpr"),  QStringLiteral("continue"),   QStringLiteral("default"),
          QStringLiteral("delete"),     QStringLiteral("do"),         QStringLiteral("double"),
          QStringLiteral("else"),       QStringLiteral("enum"),       QStringLiteral("explicit"),
          QStringLiteral("extern"),     QStringLiteral("false"),      QStringLiteral("final"),
          QStringLiteral("float"),      QStringLiteral("for"),        QStringLiteral("if"),
          QStringLiteral("inline"),     QStringLiteral("int"),        QStringLiteral("int8_t"),
          QStringLiteral("int16_t"),    QStringLiteral("int32_t"),    QStringLiteral("int64_t"),
          QStringLiteral("long"),       QStringLiteral("mutable"),    QStringLiteral("namespace"),
          QStringLiteral("new"),        QStringLiteral("noexcept"),   QStringLiteral("nullptr"),
          QStringLiteral("operator"),   QStringLiteral("override"),   QStringLiteral("private"),
          QStringLiteral("protected"),  QStringLiteral("public"),     QStringLiteral("return"),
          QStringLiteral("short"),      QStringLiteral("signed"),     QStringLiteral("size_t"),
          QStringLiteral("sizeof"),     QStringLiteral("static"),     QStringLiteral("struct"),
          QStringLiteral("switch"),     QStringLiteral("template"),   QStringLiteral("this"),
          QStringLiteral("throw"),      QStringLiteral("true"),       QStringLiteral("try"),
          QStringLiteral("typedef"),    QStringLiteral("typename"),   QStringLiteral("uint8_t"),
          QStringLiteral("uint16_t"),   QStringLiteral("uint32_t"),   QStringLiteral("uint64_t"),
          QStringLiteral("union"),      QStringLiteral("unsigned"),   QStringLiteral("using"),
          QStringLiteral("virtual"),    QStringLiteral("void"),       QStringLiteral("volatile"),
          QStringLiteral("while")}},
        {QStringLiteral("luau"),
         {QStringLiteral("and"),      QStringLiteral("break"),    QStringLiteral("continue"),
          QStringLiteral("do"),       QStringLiteral("else"),     QStringLiteral("elseif"),
          QStringLiteral("end"),      QStringLiteral("export"),   QStringLiteral("false"),
          QStringLiteral("for"),      QStringLiteral("function"), QStringLiteral("if"),
          QStringLiteral("in"),       QStringLiteral("local"),    QStringLiteral("nil"),
          QStringLiteral("not"),      QStringLiteral("or"),       QStringLiteral("repeat"),
          QStringLiteral("return"),   QStringLiteral("then"),     QStringLiteral("true"),
          QStringLiteral("type"),     QStringLiteral("typeof"),   QStringLiteral("until"),
          QStringLiteral("while")}},
    };
    return sets;
}

const QHash<QString, QSet<QString>> &builtinSets() {
    static const QHash<QString, QSet<QString>> sets{
        {QStringLiteral("javascript"),
         {QStringLiteral("Array"),      QStringLiteral("Boolean"),    QStringLiteral("Date"),
          QStringLiteral("Error"),      QStringLiteral("Infinity"),   QStringLiteral("JSON"),
          QStringLiteral("Map"),        QStringLiteral("Math"),       QStringLiteral("NaN"),
          QStringLiteral("Number"),     QStringLiteral("Object"),     QStringLiteral("Promise"),
          QStringLiteral("RegExp"),     QStringLiteral("Set"),        QStringLiteral("String"),
          QStringLiteral("Symbol"),     QStringLiteral("audio"),      QStringLiteral("console"),
          QStringLiteral("ctx"),        QStringLiteral("entity"),     QStringLiteral("globalThis"),
          QStringLiteral("input"),      QStringLiteral("isFinite"),   QStringLiteral("isNaN"),
          QStringLiteral("nodetool"),   QStringLiteral("parseFloat"), QStringLiteral("parseInt"),
          QStringLiteral("physics"),    QStringLiteral("world")}},
        {QStringLiteral("python"),
         {QStringLiteral("Exception"),  QStringLiteral("abs"),        QStringLiteral("bool"),
          QStringLiteral("dict"),       QStringLiteral("enumerate"),  QStringLiteral("filter"),
          QStringLiteral("float"),      QStringLiteral("int"),        QStringLiteral("isinstance"),
          QStringLiteral("len"),        QStringLiteral("list"),       QStringLiteral("map"),
          QStringLiteral("max"),        QStringLiteral("min"),        QStringLiteral("print"),
          QStringLiteral("range"),      QStringLiteral("set"),        QStringLiteral("str"),
          QStringLiteral("sum"),        QStringLiteral("super"),      QStringLiteral("tuple"),
          QStringLiteral("zip")}},
        {QStringLiteral("luau"),
         {QStringLiteral("after"),      QStringLiteral("assert"),     QStringLiteral("bit32"),
          QStringLiteral("cancelTimer"),QStringLiteral("command"),    QStringLiteral("ctx"),
          QStringLiteral("error"),      QStringLiteral("every"),      QStringLiteral("ipairs"),
          QStringLiteral("log"),        QStringLiteral("math"),       QStringLiteral("next"),
          QStringLiteral("pairs"),      QStringLiteral("pcall"),      QStringLiteral("string"),
          QStringLiteral("table"),      QStringLiteral("tonumber"),   QStringLiteral("tostring"),
          QStringLiteral("utf8"),       QStringLiteral("vector"),     QStringLiteral("xpcall")}},
    };
    return sets;
}

QChar matchingCloser(QChar open) {
    switch (open.unicode()) {
    case '(':
        return QLatin1Char(')');
    case '[':
        return QLatin1Char(']');
    case '{':
        return QLatin1Char('}');
    case '"':
        return QLatin1Char('"');
    case '\'':
        return QLatin1Char('\'');
    case '`':
        return QLatin1Char('`');
    default:
        return {};
    }
}

bool isClosingToken(QChar ch) {
    switch (ch.unicode()) {
    case ')':
    case ']':
    case '}':
    case '"':
    case '\'':
    case '`':
        return true;
    default:
        return false;
    }
}

bool isQuoteBoundaryAfter(QChar next) {
    if (next.isNull() || next.isSpace()) {
        return true;
    }
    switch (next.unicode()) {
    case ')':
    case ']':
    case '}':
    case ',':
    case ';':
        return true;
    default:
        return false;
    }
}

qsizetype findUnescapedBacktick(const QString &text, qsizetype from) {
    for (qsizetype i = from; i < text.size(); ++i) {
        if (text[i] == QLatin1Char('\\')) {
            ++i;
            continue;
        }
        if (text[i] == QLatin1Char('`')) {
            return i;
        }
    }
    return -1;
}

int clampedDocPos(const QTextDocument *doc, int pos) {
    const int maxPos = std::max(0, doc->characterCount() - 1);
    return std::clamp(pos, 0, maxPos);
}

QChar charAtDocument(const QTextDocument *doc, int pos) {
    if (doc == nullptr || pos < 0 || pos >= doc->characterCount() - 1) {
        return {};
    }
    const QChar ch = doc->characterAt(pos);
    return ch == QChar::ParagraphSeparator ? QLatin1Char('\n') : ch;
}

} // namespace

// UI thread only.
// Internal syntax highlighter owned by CodeDocumentHelper's QObject parent tree.
class CodeSyntaxHighlighter : public QSyntaxHighlighter {
public:
    explicit CodeSyntaxHighlighter(QObject *parent) : QSyntaxHighlighter(parent) {}

    void setLanguageFamily(const QString &family) {
        if (m_family == family) {
            return;
        }
        m_family = family;
        rehighlight();
    }

    void setDark(bool dark) {
        if (m_dark == dark) {
            return;
        }
        m_dark = dark;
        rehighlight();
    }

protected:
    void highlightBlock(const QString &text) override {
        if (m_family.isEmpty()) {
            setCurrentBlockState(kStateNormal);
            return;
        }

        const CodeDocumentHelper::Palette colours = CodeDocumentHelper::syntaxPalette(m_dark);
        if (m_family == QLatin1StringView("markdown")) {
            highlightMarkdownBlock(text, colours);
            return;
        }

        if (text.isEmpty()) {
            const int prevState = previousBlockState();
            setCurrentBlockState(prevState >= 0 ? prevState : kStateNormal);
            return;
        }

        auto paint = [this](qsizetype start, qsizetype length, const QColor &colour) {
            if (length <= 0) {
                return;
            }
            QTextCharFormat format;
            format.setForeground(colour);
            setFormat(static_cast<int>(start), static_cast<int>(length), format);
        };

        const bool isJs = m_family == QLatin1StringView("javascript");
        const bool isJson = m_family == QLatin1StringView("json");
        const bool isPython = m_family == QLatin1StringView("python");
        const bool isCpp = m_family == QLatin1StringView("cpp");
        const bool isLuau = m_family == QLatin1StringView("luau");
        const bool hashComments = isPython;
        const bool slashComments = isJs || isCpp || isJson;

        if (isLuau) {
            highlightLuauBlock(text, colours, paint);
            return;
        }

        qsizetype at = 0;
        const int prevState = previousBlockState();

        if (slashComments && prevState == kStateBlockComment) {
            const qsizetype end = text.indexOf(QLatin1StringView("*/"));
            if (end < 0) {
                paint(0, text.size(), colours.comment);
                setCurrentBlockState(kStateBlockComment);
                return;
            }
            paint(0, end + 2, colours.comment);
            at = end + 2;
        } else if (isJs && prevState == kStateTemplateString) {
            const qsizetype end = findUnescapedBacktick(text, 0);
            if (end < 0) {
                paint(0, text.size(), colours.string);
                setCurrentBlockState(kStateTemplateString);
                return;
            }
            paint(0, end + 1, colours.string);
            at = end + 1;
        }

        setCurrentBlockState(kStateNormal);

        if (isCpp && at == 0) {
            static const QRegularExpression preprocessor(QStringLiteral(R"(^\s*#\s*[A-Za-z_]\w*)"));
            const auto preMatch = preprocessor.match(text);
            if (preMatch.hasMatch()) {
                paint(preMatch.capturedStart(), preMatch.capturedLength(), colours.keyword);
                at = preMatch.capturedEnd();
            }
        }

        static const QRegularExpression token(QStringLiteral(
            R"((//[^\n]*|/\*|#[^\n]*)|("(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|`)|(-?\b(?:0[xX][\da-fA-F]+|0[bB][01]+|0[oO][0-7]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)\b)|([A-Za-z_$][\w$]*)(\s*\()?)"));
        if (!token.isValid()) {
            qWarning("CodeSyntaxHighlighter invalid regex: %s", qPrintable(token.errorString()));
        }

        const auto &words = keywordSets().value(m_family);
        const auto &builtins = builtinSets().value(m_family);

        auto matches = token.globalMatch(text, at);
        while (matches.hasNext()) {
            const auto match = matches.next();

            if (match.capturedStart(1) >= 0) {
                const QString comment = match.captured(1);
                if (comment.startsWith(QLatin1Char('#'))) {
                    if (!hashComments) {
                        continue;
                    }
                    paint(match.capturedStart(1), text.size() - match.capturedStart(1), colours.comment);
                    return;
                }
                if (!slashComments) {
                    continue;
                }
                if (comment == QLatin1StringView("/*")) {
                    const qsizetype end = text.indexOf(QLatin1StringView("*/"), match.capturedEnd(1));
                    if (end < 0) {
                        paint(match.capturedStart(1), text.size() - match.capturedStart(1), colours.comment);
                        setCurrentBlockState(kStateBlockComment);
                        return;
                    }
                    paint(match.capturedStart(1), end + 2 - match.capturedStart(1), colours.comment);
                    matches = token.globalMatch(text, end + 2);
                    continue;
                }
                paint(match.capturedStart(1), text.size() - match.capturedStart(1), colours.comment);
                return;
            }

            if (match.capturedStart(2) >= 0) {
                const QString str = match.captured(2);
                if (str == QLatin1StringView("`")) {
                    if (!isJs) {
                        continue;
                    }
                    const qsizetype end = findUnescapedBacktick(text, match.capturedEnd(2));
                    if (end < 0) {
                        paint(match.capturedStart(2), text.size() - match.capturedStart(2), colours.string);
                        setCurrentBlockState(kStateTemplateString);
                        return;
                    }
                    paint(match.capturedStart(2), end + 1 - match.capturedStart(2), colours.string);
                    matches = token.globalMatch(text, end + 1);
                    continue;
                }
                const bool isJsonKey =
                    isJson && QStringView(text).mid(match.capturedEnd(2)).trimmed().startsWith(QLatin1Char(':'));
                paint(match.capturedStart(2), match.capturedLength(2), isJsonKey ? colours.key : colours.string);
            } else if (match.capturedStart(3) >= 0) {
                paint(match.capturedStart(3), match.capturedLength(3), colours.number);
            } else if (match.capturedStart(4) >= 0) {
                const QString word = match.captured(4);
                if (words.contains(word)) {
                    paint(match.capturedStart(4), word.size(), colours.keyword);
                } else if (builtins.contains(word)) {
                    paint(match.capturedStart(4), word.size(), colours.builtin);
                } else if (!isJson && match.capturedStart(5) >= 0) {
                    paint(match.capturedStart(4), word.size(), colours.function);
                }
            }
        }
    }

private:
    template <typename PaintFn>
    void highlightLuauBlock(const QString &text, const CodeDocumentHelper::Palette &colours,
                            PaintFn &&paint) {
        qsizetype at = 0;
        const int prevState = previousBlockState();

        if (prevState >= kStateLuaBlockCommentBase && prevState < kStateLuaLongStringBase) {
            const int eqCount = prevState - kStateLuaBlockCommentBase;
            const QString closer = luaLongCloser(eqCount);
            const qsizetype end = text.indexOf(closer);
            if (end < 0) {
                paint(0, text.size(), colours.comment);
                setCurrentBlockState(prevState);
                return;
            }
            paint(0, end + closer.size(), colours.comment);
            at = end + closer.size();
        } else if (prevState >= kStateLuaLongStringBase) {
            const int eqCount = prevState - kStateLuaLongStringBase;
            const QString closer = luaLongCloser(eqCount);
            const qsizetype end = text.indexOf(closer);
            if (end < 0) {
                paint(0, text.size(), colours.string);
                setCurrentBlockState(prevState);
                return;
            }
            paint(0, end + closer.size(), colours.string);
            at = end + closer.size();
        } else if (prevState == kStateTemplateString) {
            const qsizetype end = findUnescapedBacktick(text, 0);
            if (end < 0) {
                paint(0, text.size(), colours.string);
                setCurrentBlockState(kStateTemplateString);
                return;
            }
            paint(0, end + 1, colours.string);
            at = end + 1;
        }

        setCurrentBlockState(kStateNormal);

        static const QRegularExpression luaToken(QStringLiteral(
            R"((--\[=*\[|--[^\n]*)|(\[=*\[|"(?:\\.|[^"\\])*"?|'(?:\\.|[^'\\])*'?|`)|((?:(?<!\w)-)?\b(?:0[xX][\da-fA-F][\da-fA-F_]*|0[bB][01][01_]*|\d[\d_]*(?:\.\d[\d_]*)?(?:[eE][+-]?\d[\d_]*)?)\b)|([A-Za-z_]\w*)(\s*\()?)"));
        if (!luaToken.isValid()) {
            qWarning("CodeSyntaxHighlighter invalid Luau regex: %s", qPrintable(luaToken.errorString()));
        }

        const auto &words = keywordSets().value(m_family);
        const auto &builtins = builtinSets().value(m_family);

        auto matches = luaToken.globalMatch(text, at);
        while (matches.hasNext()) {
            const auto match = matches.next();

            if (match.capturedStart(1) >= 0) {
                const QString comment = match.captured(1);
                if (comment.size() >= 4 && comment.startsWith(QLatin1StringView("--[")) &&
                    comment.endsWith(QLatin1Char('['))) {
                    const int eqCount = static_cast<int>(comment.size()) - 4;
                    const QString closer = luaLongCloser(eqCount);
                    const qsizetype end = text.indexOf(closer, match.capturedEnd(1));
                    if (end < 0) {
                        paint(match.capturedStart(1), text.size() - match.capturedStart(1), colours.comment);
                        setCurrentBlockState(kStateLuaBlockCommentBase + std::min(eqCount, kMaxLuaLongEquals));
                        return;
                    }
                    paint(match.capturedStart(1), end + closer.size() - match.capturedStart(1), colours.comment);
                    matches = luaToken.globalMatch(text, end + closer.size());
                    continue;
                }
                paint(match.capturedStart(1), text.size() - match.capturedStart(1), colours.comment);
                return;
            }

            if (match.capturedStart(2) >= 0) {
                const QString str = match.captured(2);
                if (str.startsWith(QLatin1Char('['))) {
                    const int eqCount = static_cast<int>(str.size()) - 2;
                    const QString closer = luaLongCloser(eqCount);
                    const qsizetype end = text.indexOf(closer, match.capturedEnd(2));
                    if (end < 0) {
                        paint(match.capturedStart(2), text.size() - match.capturedStart(2), colours.string);
                        setCurrentBlockState(kStateLuaLongStringBase + std::min(eqCount, kMaxLuaLongEquals));
                        return;
                    }
                    paint(match.capturedStart(2), end + closer.size() - match.capturedStart(2), colours.string);
                    matches = luaToken.globalMatch(text, end + closer.size());
                    continue;
                }
                if (str == QLatin1StringView("`")) {
                    const qsizetype end = findUnescapedBacktick(text, match.capturedEnd(2));
                    if (end < 0) {
                        paint(match.capturedStart(2), text.size() - match.capturedStart(2), colours.string);
                        setCurrentBlockState(kStateTemplateString);
                        return;
                    }
                    paint(match.capturedStart(2), end + 1 - match.capturedStart(2), colours.string);
                    matches = luaToken.globalMatch(text, end + 1);
                    continue;
                }
                paint(match.capturedStart(2), match.capturedLength(2), colours.string);
            } else if (match.capturedStart(3) >= 0) {
                paint(match.capturedStart(3), match.capturedLength(3), colours.number);
            } else if (match.capturedStart(4) >= 0) {
                const QString word = match.captured(4);
                if (words.contains(word)) {
                    paint(match.capturedStart(4), word.size(), colours.keyword);
                } else if (builtins.contains(word)) {
                    paint(match.capturedStart(4), word.size(), colours.builtin);
                } else if (match.capturedStart(5) >= 0) {
                    paint(match.capturedStart(4), word.size(), colours.function);
                }
            }
        }
    }

    void paintStyled(qsizetype start, qsizetype length, const QColor &colour,
                     bool bold = false, bool italic = false, bool strikeOut = false) {
        if (length <= 0) {
            return;
        }
        QTextCharFormat format;
        format.setForeground(colour);
        if (bold) {
            format.setFontWeight(QFont::Bold);
        }
        if (italic) {
            format.setFontItalic(true);
        }
        if (strikeOut) {
            format.setFontStrikeOut(true);
        }
        setFormat(static_cast<int>(start), static_cast<int>(length), format);
    }

    void highlightYamlFrontmatterLine(const QString &text, const CodeDocumentHelper::Palette &colours) {
        qsizetype pos = 0;
        while (pos < text.size() && isHorizontalWhitespace(text[pos])) {
            ++pos;
        }
        if (pos >= text.size()) {
            return;
        }
        if (text[pos] == QLatin1Char('#')) {
            paintStyled(pos, text.size() - pos, colours.comment);
            return;
        }
        if (text[pos] == QLatin1Char('-') && pos + 1 < text.size() && isHorizontalWhitespace(text[pos + 1])) {
            paintStyled(pos, 1, colours.number);
            qsizetype valStart = pos + 1;
            while (valStart < text.size() && isHorizontalWhitespace(text[valStart])) {
                ++valStart;
            }
            if (valStart < text.size()) {
                paintStyled(valStart, text.size() - valStart, colours.string);
            }
            return;
        }
        static const QRegularExpression yamlKeyValue(QStringLiteral(R"(^(\s*)([A-Za-z0-9_.-]+)(\s*:)(.*)$)"));
        const auto match = yamlKeyValue.match(text);
        if (match.hasMatch()) {
            paintStyled(match.capturedStart(2), match.capturedLength(2), colours.key);
            paintStyled(match.capturedStart(3), match.capturedLength(3), colours.comment);
            const qsizetype valueStart = match.capturedStart(4);
            const QStringView valueView = QStringView(text).mid(valueStart);
            qsizetype lead = 0;
            while (lead < valueView.size() && isHorizontalWhitespace(valueView[lead])) {
                ++lead;
            }
            if (lead < valueView.size()) {
                const qsizetype start = valueStart + lead;
                const QColor valueColour = text[start] == QLatin1Char('#') ? colours.comment : colours.string;
                paintStyled(start, text.size() - start, valueColour);
            }
            return;
        }
        paintStyled(pos, text.size() - pos, colours.comment);
    }

    void highlightMarkdownInline(const QString &text, qsizetype start, qsizetype end,
                                 const CodeDocumentHelper::Palette &colours,
                                 bool baseBold, bool baseItalic, int depth = 0) {
        qsizetype i = start;
        while (i < end) {
            const QChar ch = text[i];

            if (ch == QLatin1Char('\\') && i + 1 < end) {
                i += 2;
                continue;
            }

            if (ch == QLatin1Char('`')) {
                qsizetype tickRun = 0;
                while (i + tickRun < end && text[i + tickRun] == QLatin1Char('`')) {
                    ++tickRun;
                }
                const qsizetype closeTick = findClosingBacktickRun(text, i + tickRun, end, tickRun);
                if (closeTick >= 0) {
                    const qsizetype spanEnd = closeTick + tickRun;
                    paintStyled(i, spanEnd - i, colours.string, baseBold, baseItalic);
                    i = spanEnd;
                    continue;
                }
                i += tickRun;
                continue;
            }

            if (ch == QLatin1Char('[') || (ch == QLatin1Char('!') && i + 1 < end && text[i + 1] == QLatin1Char('['))) {
                qsizetype bracketOpen = -1;
                qsizetype bracketClose = -1;
                qsizetype parenOpen = -1;
                qsizetype parenClose = -1;
                if (findMarkdownLinkOrImage(text, i, end, bracketOpen, bracketClose, parenOpen, parenClose)) {
                    if (ch == QLatin1Char('!')) {
                        paintStyled(i, 1, colours.keyword, baseBold, baseItalic);
                    }
                    paintStyled(bracketOpen, bracketClose - bracketOpen + 1, colours.function, baseBold, baseItalic);
                    paintStyled(parenOpen, parenClose - parenOpen + 1, colours.builtin, baseBold, baseItalic);
                    i = parenClose + 1;
                    continue;
                }
                ++i;
                continue;
            }

            if (ch == QLatin1Char('~')) {
                qsizetype tildeRun = 0;
                while (i + tildeRun < end && text[i + tildeRun] == QLatin1Char('~')) {
                    ++tildeRun;
                }
                if (tildeRun == 2 && i + 2 < end && !text[i + 2].isSpace()) {
                    const qsizetype closePos = findMarkdownStrikethroughClose(text, i + 2, end);
                    if (closePos >= 0) {
                        const qsizetype spanEnd = closePos + 2;
                        paintStyled(i, spanEnd - i, colours.comment, baseBold, baseItalic, true);
                        i = spanEnd;
                        continue;
                    }
                }
                i += tildeRun;
                continue;
            }

            if (ch == QLatin1Char('*') || ch == QLatin1Char('_')) {
                qsizetype runLen = 0;
                while (i + runLen < end && text[i + runLen] == ch) {
                    ++runLen;
                }
                if (runLen >= 1 && runLen <= 3 && i + runLen < end && !text[i + runLen].isSpace()) {
                    const bool intrawordUnderscore =
                        ch == QLatin1Char('_') && i > 0 && text[i - 1].isLetterOrNumber();
                    if (!intrawordUnderscore) {
                        const qsizetype closePos = findMarkdownEmphasisClose(text, i + runLen, end, ch, runLen);
                        if (closePos >= 0) {
                            const qsizetype spanEnd = closePos + runLen;
                            const bool isBold = baseBold || runLen >= 2;
                            const bool isItalic = baseItalic || runLen == 1 || runLen == 3;
                            const QColor colour = runLen >= 2 ? colours.number : colours.keyword;
                            paintStyled(i, spanEnd - i, colour, isBold, isItalic);
                            if (depth < kMaxMarkdownInlineDepth && closePos > i + runLen) {
                                highlightMarkdownInline(text, i + runLen, closePos, colours,
                                                        isBold, isItalic, depth + 1);
                            }
                            i = spanEnd;
                            continue;
                        }
                    }
                }
                i += runLen;
                continue;
            }

            ++i;
        }
    }

    void highlightMarkdownBlock(const QString &text, const CodeDocumentHelper::Palette &colours) {
        const int prevState = previousBlockState();

        // Continue YAML frontmatter started on block 0.
        if (prevState == kStateMarkdownFrontmatter) {
            if (text.isEmpty()) {
                setCurrentBlockState(kStateMarkdownFrontmatter);
                return;
            }
            if (isYamlFrontmatterDelimiter(text, QLatin1StringView("---")) ||
                isYamlFrontmatterDelimiter(text, QLatin1StringView("..."))) {
                paintStyled(0, text.size(), colours.comment);
                setCurrentBlockState(kStateNormal);
                return;
            }
            highlightYamlFrontmatterLine(text, colours);
            setCurrentBlockState(kStateMarkdownFrontmatter);
            return;
        }

        // Continue fenced code blocks (backtick or tilde), matching fence char and minimum length.
        if (isMarkdownBacktickFenceState(prevState) || isMarkdownTildeFenceState(prevState)) {
            if (text.isEmpty()) {
                setCurrentBlockState(prevState);
                return;
            }
            const bool isBacktick = isMarkdownBacktickFenceState(prevState);
            const QChar fenceChar = isBacktick ? QLatin1Char('`') : QLatin1Char('~');
            const int fenceLen = prevState - (isBacktick ? kStateMarkdownBacktickFenceBase
                                                         : kStateMarkdownTildeFenceBase);
            if (isMarkdownFenceClose(text, fenceChar, fenceLen)) {
                paintStyled(0, text.size(), colours.comment);
                setCurrentBlockState(kStateNormal);
                return;
            }
            paintStyled(0, text.size(), colours.string);
            setCurrentBlockState(prevState);
            return;
        }

        setCurrentBlockState(kStateNormal);
        if (text.isEmpty()) {
            return;
        }

        // YAML frontmatter opener at block 0.
        if (currentBlock().blockNumber() == 0 &&
            isYamlFrontmatterDelimiter(text, QLatin1StringView("---"))) {
            paintStyled(0, text.size(), colours.comment);
            setCurrentBlockState(kStateMarkdownFrontmatter);
            return;
        }

        // Fenced code block opener (``` or ~~~).
        QChar fenceChar;
        int fenceLen = 0;
        qsizetype fenceEnd = 0;
        if (parseMarkdownFenceOpen(text, fenceChar, fenceLen, fenceEnd)) {
            paintStyled(0, fenceEnd, colours.comment);
            if (fenceEnd < text.size()) {
                paintStyled(fenceEnd, text.size() - fenceEnd, colours.builtin);
            }
            const int base = fenceChar == QLatin1Char('`') ? kStateMarkdownBacktickFenceBase
                                                           : kStateMarkdownTildeFenceBase;
            setCurrentBlockState(base + fenceLen);
            return;
        }

        // ATX headings (# through ######).
        qsizetype contentStart = 0;
        if (parseMarkdownAtxHeading(text, contentStart)) {
            paintStyled(0, text.size(), colours.key, true, false);
            if (contentStart < text.size()) {
                highlightMarkdownInline(text, contentStart, text.size(), colours, true, false);
            }
            return;
        }

        // Horizontal rules (---, ***, ___), checked before list markers.
        if (isMarkdownHorizontalRule(text)) {
            paintStyled(0, text.size(), colours.comment);
            return;
        }

        // Blockquotes (>).
        if (parseMarkdownBlockquote(text, contentStart)) {
            paintStyled(0, text.size(), colours.comment, false, true);
            if (contentStart < text.size()) {
                highlightMarkdownInline(text, contentStart, text.size(), colours, false, true);
            }
            return;
        }

        // List markers (-, *, +, 1.) and optional GFM task checkboxes ([ ], [x], [X]).
        MarkdownListMatch listMatch;
        if (parseMarkdownListItem(text, listMatch)) {
            paintStyled(listMatch.markerStart, listMatch.markerLen, colours.number);
            if (listMatch.checkboxStart >= 0) {
                paintStyled(listMatch.checkboxStart, listMatch.checkboxLen, colours.keyword);
            }
            if (listMatch.contentStart < text.size()) {
                highlightMarkdownInline(text, listMatch.contentStart, text.size(), colours, false, false);
            }
            return;
        }

        highlightMarkdownInline(text, 0, text.size(), colours, false, false);
    }

    QString m_family = QStringLiteral("javascript");
    bool m_dark = true;
};

CodeDocumentHelper::CodeDocumentHelper(QObject *parent)
    : QObject(parent),
      m_highlighter(new CodeSyntaxHighlighter(this)) // NOLINT(cppcoreguidelines-owning-memory): parented to this
{
    m_highlighter->setLanguageFamily(languageFamily(m_language));
    m_highlighter->setDark(m_dark);
}

CodeDocumentHelper::~CodeDocumentHelper() {
    disconnect(m_blockCountConnection);
    disconnect(m_contentsChangedConnection);
    if (m_highlighter != nullptr) {
        m_highlighter->setDocument(nullptr);
    }
}

QString CodeDocumentHelper::languageFamily(const QString &language) {
    static const QHash<QString, QString> families{
        {QStringLiteral("js"), QStringLiteral("javascript")},
        {QStringLiteral("javascript"), QStringLiteral("javascript")},
        {QStringLiteral("jsx"), QStringLiteral("javascript")},
        {QStringLiteral("ts"), QStringLiteral("javascript")},
        {QStringLiteral("typescript"), QStringLiteral("javascript")},
        {QStringLiteral("tsx"), QStringLiteral("javascript")},
        {QStringLiteral("mjs"), QStringLiteral("javascript")},
        {QStringLiteral("cjs"), QStringLiteral("javascript")},
        {QStringLiteral("qml"), QStringLiteral("javascript")},
        {QStringLiteral("json"), QStringLiteral("json")},
        {QStringLiteral("jsonc"), QStringLiteral("json")},
        {QStringLiteral("py"), QStringLiteral("python")},
        {QStringLiteral("python"), QStringLiteral("python")},
        {QStringLiteral("c"), QStringLiteral("cpp")},
        {QStringLiteral("h"), QStringLiteral("cpp")},
        {QStringLiteral("cc"), QStringLiteral("cpp")},
        {QStringLiteral("cpp"), QStringLiteral("cpp")},
        {QStringLiteral("c++"), QStringLiteral("cpp")},
        {QStringLiteral("hpp"), QStringLiteral("cpp")},
        {QStringLiteral("lua"), QStringLiteral("luau")},
        {QStringLiteral("luau"), QStringLiteral("luau")},
        {QStringLiteral("markdown"), QStringLiteral("markdown")},
        {QStringLiteral("md"), QStringLiteral("markdown")},
        {QStringLiteral("plain"), QString()},
        {QStringLiteral("text"), QString()},
    };
    return families.value(language.trimmed().toLower());
}

CodeDocumentHelper::Palette CodeDocumentHelper::syntaxPalette(bool dark) {
    if (dark) {
        return Palette{
            QColor(QStringLiteral("#7a828e")),
            QColor(QStringLiteral("#c678dd")),
            QColor(QStringLiteral("#e06c75")),
            QColor(QStringLiteral("#98c379")),
            QColor(QStringLiteral("#d19a66")),
            QColor(QStringLiteral("#61afef")),
            QColor(QStringLiteral("#56b6c2")),
        };
    }
    return Palette{
        QColor(QStringLiteral("#6a737d")),
        QColor(QStringLiteral("#a626a4")),
        QColor(QStringLiteral("#d73a49")),
        QColor(QStringLiteral("#50a14f")),
        QColor(QStringLiteral("#986801")),
        QColor(QStringLiteral("#2f62c4")),
        QColor(QStringLiteral("#0e7490")),
    };
}

void CodeDocumentHelper::setDocument(QQuickTextDocument *document) {
    if (m_document == document) {
        return;
    }
    m_document = document;
    attachTextDocument(document != nullptr ? document->textDocument() : nullptr);
    emit documentChanged();
}

void CodeDocumentHelper::setTextDocument(QTextDocument *textDocument) {
    if (m_document != nullptr && m_document->textDocument() != textDocument) {
        m_document = nullptr;
        emit documentChanged();
    }
    attachTextDocument(textDocument);
}

void CodeDocumentHelper::attachTextDocument(QTextDocument *textDocument) {
    if (m_textDocument == textDocument) {
        return;
    }
    disconnect(m_blockCountConnection);
    disconnect(m_contentsChangedConnection);
    m_textDocument = textDocument;
    if (m_highlighter != nullptr) {
        m_highlighter->setDocument(m_textDocument);
        if (m_textDocument != nullptr) {
            m_highlighter->rehighlight();
        }
    }
    if (m_textDocument != nullptr) {
        m_blockCountConnection = connect(m_textDocument, &QTextDocument::blockCountChanged, this, [this](int) {
            updateLineCount();
            updateCursorMetrics();
        });
        m_contentsChangedConnection = connect(m_textDocument, &QTextDocument::contentsChanged, this, [this]() {
            updateLineCount();
            updateCursorMetrics();
        });
    }
    updateLineCount();
    updateCursorMetrics();
}

void CodeDocumentHelper::setLanguage(const QString &language) {
    if (m_language == language) {
        return;
    }
    m_language = language;
    if (m_highlighter != nullptr) {
        m_highlighter->setLanguageFamily(languageFamily(m_language));
    }
    emit languageChanged();
}

void CodeDocumentHelper::setDark(bool dark) {
    if (m_dark == dark) {
        return;
    }
    m_dark = dark;
    if (m_highlighter != nullptr) {
        m_highlighter->setDark(m_dark);
    }
    emit darkChanged();
}

void CodeDocumentHelper::setCursorPosition(int position) {
    const int clamped = std::max(0, position);
    if (m_cursorPosition == clamped) {
        return;
    }
    m_cursorPosition = clamped;
    emit cursorPositionChanged();
    updateCursorMetrics();
}

void CodeDocumentHelper::updateCursorMetrics() {
    int nextLine = 0;
    int nextColumn = 0;
    if (m_textDocument != nullptr) {
        const int pos = clampedDocPos(m_textDocument, m_cursorPosition);
        const QTextBlock block = m_textDocument->findBlock(pos);
        if (block.isValid()) {
            nextLine = block.blockNumber();
            nextColumn = std::max(0, pos - block.position());
        }
    }
    const bool lineChanged = nextLine != m_cursorLine;
    const bool colChanged = nextColumn != m_cursorColumn;
    m_cursorLine = nextLine;
    m_cursorColumn = nextColumn;
    if (lineChanged) {
        emit cursorLineChanged();
    }
    if (colChanged) {
        emit cursorColumnChanged();
    }
}

void CodeDocumentHelper::updateLineCount() {
    const int nextCount = m_textDocument != nullptr ? std::max(1, m_textDocument->blockCount()) : 1;
    if (nextCount == m_lineCount) {
        return;
    }
    m_lineCount = nextCount;
    emit lineCountChanged();
}

void CodeDocumentHelper::setLastSelection(int start, int end) {
    if (m_lastSelectionStart == start && m_lastSelectionEnd == end) {
        return;
    }
    m_lastSelectionStart = start;
    m_lastSelectionEnd = end;
    emit lastSelectionChanged();
}

int CodeDocumentHelper::lineStartPosition(int line) const {
    if (m_textDocument == nullptr) {
        return 0;
    }
    const int count = std::max(1, m_textDocument->blockCount());
    const int clamped = std::clamp(line, 0, count - 1);
    const QTextBlock block = m_textDocument->findBlockByNumber(clamped);
    return block.isValid() ? block.position() : 0;
}

int CodeDocumentHelper::lineOfPosition(int position) const {
    if (m_textDocument == nullptr) {
        return 0;
    }
    const int last = std::max(0, m_textDocument->characterCount() - 1);
    const QTextBlock block = m_textDocument->findBlock(std::clamp(position, 0, last));
    return block.isValid() ? block.blockNumber() : 0;
}

bool CodeDocumentHelper::indentSelection(int selStart, int selEnd, bool outdent) {
    if (m_textDocument == nullptr) {
        return false;
    }
    const int lo = clampedDocPos(m_textDocument, std::min(selStart, selEnd));
    const int hi = clampedDocPos(m_textDocument, std::max(selStart, selEnd));
    const bool single = (lo == hi);

    QTextCursor cursor(m_textDocument);
    if (!outdent && single) {
        cursor.beginEditBlock();
        cursor.setPosition(lo);
        cursor.insertText(kIndentUnit);
        cursor.endEditBlock();
        const int nextPos = lo + static_cast<int>(kIndentUnit.size());
        setLastSelection(nextPos, nextPos);
        return true;
    }

    const QTextBlock startBlock = m_textDocument->findBlock(lo);
    const QTextBlock endBlock = m_textDocument->findBlock(hi > lo ? hi - 1 : hi);
    if (!startBlock.isValid() || !endBlock.isValid()) {
        return false;
    }

    const int startLine = startBlock.blockNumber();
    const int endLine = endBlock.blockNumber();
    bool changed = false;
    int firstLineDelta = 0;

    cursor.beginEditBlock();
    for (int line = startLine; line <= endLine; ++line) {
        const QTextBlock block = m_textDocument->findBlockByNumber(line);
        if (!block.isValid()) {
            continue;
        }
        if (!outdent) {
            cursor.setPosition(block.position());
            cursor.insertText(kIndentUnit);
            changed = true;
            if (line == startLine) {
                firstLineDelta = static_cast<int>(kIndentUnit.size());
            }
        } else {
            const QString text = block.text();
            int removeCount = 0;
            if (text.startsWith(kIndentUnit)) {
                removeCount = static_cast<int>(kIndentUnit.size());
            } else if (!text.isEmpty() && (text[0] == QLatin1Char(' ') || text[0] == QLatin1Char('\t'))) {
                removeCount = 1;
            }
            if (removeCount > 0) {
                cursor.setPosition(block.position());
                cursor.setPosition(block.position() + removeCount, QTextCursor::KeepAnchor);
                cursor.removeSelectedText();
                changed = true;
                if (line == startLine) {
                    firstLineDelta = -removeCount;
                }
            }
        }
    }
    cursor.endEditBlock();

    if (!changed) {
        return false;
    }

    const QTextBlock updatedStart = m_textDocument->findBlockByNumber(startLine);
    const QTextBlock updatedEnd = m_textDocument->findBlockByNumber(endLine);
    const int rangeStart = updatedStart.position();
    const int rangeEnd = updatedEnd.position() + std::max(0, updatedEnd.length() - 1);
    if (single) {
        const int nextPos = std::clamp(lo + firstLineDelta, rangeStart, rangeEnd);
        setLastSelection(nextPos, nextPos);
    } else {
        setLastSelection(rangeStart, rangeEnd);
    }
    return true;
}

bool CodeDocumentHelper::toggleComments(int selStart, int selEnd) {
    if (m_textDocument == nullptr) {
        return false;
    }
    const int lo = clampedDocPos(m_textDocument, std::min(selStart, selEnd));
    const int hi = clampedDocPos(m_textDocument, std::max(selStart, selEnd));
    const bool single = (lo == hi);

    const QTextBlock startBlock = m_textDocument->findBlock(lo);
    const QTextBlock endBlock = m_textDocument->findBlock(hi > lo ? hi - 1 : hi);
    if (!startBlock.isValid() || !endBlock.isValid()) {
        return false;
    }

    const QString family = languageFamily(m_language);
    const QString prefix = family == QLatin1StringView("python") ? QStringLiteral("# ")
                         : family == QLatin1StringView("luau")   ? QStringLiteral("-- ")
                                                                 : QStringLiteral("// ");
    const QString bare = family == QLatin1StringView("python") ? QStringLiteral("#")
                       : family == QLatin1StringView("luau")   ? QStringLiteral("--")
                                                               : QStringLiteral("//");

    const int startLine = startBlock.blockNumber();
    const int endLine = endBlock.blockNumber();

    bool hasFilled = false;
    bool allCommented = true;
    for (int line = startLine; line <= endLine; ++line) {
        const QTextBlock block = m_textDocument->findBlockByNumber(line);
        const QString trimmed = block.text().trimmed();
        if (trimmed.isEmpty()) {
            continue;
        }
        hasFilled = true;
        if (!trimmed.startsWith(bare)) {
            allCommented = false;
            break;
        }
    }

    if (!hasFilled) {
        return false;
    }

    QTextCursor cursor(m_textDocument);
    int firstLineDelta = 0;
    cursor.beginEditBlock();
    for (int line = startLine; line <= endLine; ++line) {
        const QTextBlock block = m_textDocument->findBlockByNumber(line);
        const QString text = block.text();
        if (text.trimmed().isEmpty()) {
            continue;
        }
        qsizetype indent = 0;
        while (indent < text.size() && text[indent].isSpace()) {
            ++indent;
        }
        const int insertPos = block.position() + static_cast<int>(indent);
        if (!allCommented) {
            cursor.setPosition(insertPos);
            cursor.insertText(prefix);
            if (line == startLine) {
                firstLineDelta = static_cast<int>(prefix.size());
            }
        } else {
            const QStringView rest = QStringView(text).mid(indent);
            const int removeLen = rest.startsWith(prefix) ? static_cast<int>(prefix.size())
                                                          : static_cast<int>(bare.size());
            cursor.setPosition(insertPos);
            cursor.setPosition(insertPos + removeLen, QTextCursor::KeepAnchor);
            cursor.removeSelectedText();
            if (line == startLine) {
                firstLineDelta = -removeLen;
            }
        }
    }
    cursor.endEditBlock();

    const QTextBlock updatedStart = m_textDocument->findBlockByNumber(startLine);
    const QTextBlock updatedEnd = m_textDocument->findBlockByNumber(endLine);
    const int rangeStart = updatedStart.position();
    const int rangeEnd = updatedEnd.position() + std::max(0, updatedEnd.length() - 1);
    if (single) {
        const int nextPos = std::clamp(lo + firstLineDelta, rangeStart, rangeEnd);
        setLastSelection(nextPos, nextPos);
    } else {
        setLastSelection(rangeStart, rangeEnd);
    }
    return true;
}

bool CodeDocumentHelper::autoIndentNewline(int selStart, int selEnd) {
    if (m_textDocument == nullptr) {
        return false;
    }
    const int lo = clampedDocPos(m_textDocument, std::min(selStart, selEnd));
    const int hi = clampedDocPos(m_textDocument, std::max(selStart, selEnd));

    const QTextBlock block = m_textDocument->findBlock(lo);
    if (!block.isValid()) {
        return false;
    }

    const QString lineText = block.text();
    const int col = std::clamp(lo - block.position(), 0, static_cast<int>(lineText.size()));
    const QStringView before = QStringView(lineText).left(col);

    qsizetype indentLen = 0;
    while (indentLen < before.size() && (before[indentLen] == QLatin1Char(' ') || before[indentLen] == QLatin1Char('\t'))) {
        ++indentLen;
    }
    const QString indent = before.left(indentLen).toString();

    const QStringView beforeTrimmed = before.trimmed();
    const bool opener = !beforeTrimmed.isEmpty() && [&]() {
        const QChar last = beforeTrimmed.back();
        return last == QLatin1Char('{') || last == QLatin1Char('[') || last == QLatin1Char('(') ||
               last == QLatin1Char(':');
    }();

    const QChar afterChar = charAtDocument(m_textDocument, hi);
    const bool closer = afterChar == QLatin1Char('}') || afterChar == QLatin1Char(']') ||
                        afterChar == QLatin1Char(')');

    QTextCursor cursor(m_textDocument);
    cursor.beginEditBlock();
    cursor.setPosition(lo);
    if (hi > lo) {
        cursor.setPosition(hi, QTextCursor::KeepAnchor);
        cursor.removeSelectedText();
    }

    int nextPos = lo;
    if (opener && closer) {
        const QString inserted = QLatin1Char('\n') + indent + kIndentUnit + QLatin1Char('\n') + indent;
        cursor.insertText(inserted);
        nextPos = lo + 1 + static_cast<int>(indent.size()) + static_cast<int>(kIndentUnit.size());
    } else {
        const QString inserted = QLatin1Char('\n') + indent + (opener ? QString(kIndentUnit) : QString());
        cursor.insertText(inserted);
        nextPos = lo + static_cast<int>(inserted.size());
    }
    cursor.endEditBlock();

    setLastSelection(nextPos, nextPos);
    return true;
}

bool CodeDocumentHelper::isOvertypeChar(int cursorPos, const QString &ch) const {
    if (m_textDocument == nullptr || ch.size() != 1) {
        return false;
    }
    const QChar typed = ch[0];
    if (!isClosingToken(typed)) {
        return false;
    }
    return charAtDocument(m_textDocument, cursorPos) == typed;
}

bool CodeDocumentHelper::canAutoPair(int cursorPos, const QString &ch) const {
    if (m_textDocument == nullptr || ch.size() != 1) {
        return false;
    }
    const QChar open = ch[0];
    const QChar close = matchingCloser(open);
    if (close.isNull()) {
        return false;
    }
    if (open == close) {
        const QChar next = charAtDocument(m_textDocument, cursorPos);
        return isQuoteBoundaryAfter(next);
    }
    return true;
}

bool CodeDocumentHelper::insertAutoPair(int selStart, int selEnd, const QString &ch) {
    if (m_textDocument == nullptr || selStart != selEnd || !canAutoPair(selStart, ch)) {
        return false;
    }
    const int pos = clampedDocPos(m_textDocument, selStart);
    const QChar open = ch[0];
    const QChar close = matchingCloser(open);

    QTextCursor cursor(m_textDocument);
    cursor.beginEditBlock();
    cursor.setPosition(pos);
    cursor.insertText(QString(open) + close);
    cursor.endEditBlock();

    setLastSelection(pos + 1, pos + 1);
    return true;
}

bool CodeDocumentHelper::canDeleteEmptyPair(int cursorPos) const {
    if (m_textDocument == nullptr || cursorPos <= 0) {
        return false;
    }
    const QChar prev = charAtDocument(m_textDocument, cursorPos - 1);
    const QChar next = charAtDocument(m_textDocument, cursorPos);
    const QChar expectedClose = matchingCloser(prev);
    return !expectedClose.isNull() && next == expectedClose;
}

bool CodeDocumentHelper::deleteEmptyPair(int cursorPos) {
    if (!canDeleteEmptyPair(cursorPos)) {
        return false;
    }
    QTextCursor cursor(m_textDocument);
    cursor.beginEditBlock();
    cursor.setPosition(cursorPos - 1);
    cursor.setPosition(cursorPos + 1, QTextCursor::KeepAnchor);
    cursor.removeSelectedText();
    cursor.endEditBlock();

    setLastSelection(cursorPos - 1, cursorPos - 1);
    return true;
}
