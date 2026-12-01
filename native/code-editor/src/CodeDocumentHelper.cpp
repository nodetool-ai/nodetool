#include "CodeDocumentHelper.h"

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
        if (m_family.isEmpty() || text.isEmpty()) {
            setCurrentBlockState(kStateNormal);
            return;
        }

        const CodeDocumentHelper::Palette colours = CodeDocumentHelper::syntaxPalette(m_dark);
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
