#include "core/DocumentAssist.h"

#include <QRegularExpression>
#include <optional>

namespace nt::document_editor {

namespace {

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

std::optional<QString> betweenTag(const QString& raw, QStringView tag) {
    const QString openTag = QStringLiteral("<") + tag.toString() + QStringLiteral(">");
    const qsizetype open = raw.indexOf(openTag, 0, Qt::CaseInsensitive);
    if (open < 0) {
        return std::nullopt;
    }
    const qsizetype from = open + openTag.size();
    const QString closeTag = QStringLiteral("</") + tag.toString() + QStringLiteral(">");
    const qsizetype close = raw.indexOf(closeTag, from, Qt::CaseInsensitive);
    if (close < 0) {
        return raw.mid(from);
    }
    return raw.mid(from, close - from);
}

bool hasControlCharacter(const QString& value) noexcept {
    for (qsizetype index = 0; index < value.size(); ++index) {
        const ushort code = value.at(index).unicode();
        if (code <= 0x1Fu || code == 0x7Fu) {
            return true;
        }
    }
    return false;
}

bool isReservedSegment(const QString& value) noexcept {
    return value.isEmpty() || value == u"." || value == u"..";
}

bool hasInvalidFilenameChar(const QString& value) noexcept {
    for (qsizetype i = 0; i < value.size(); ++i) {
        switch (value.at(i).unicode()) {
        case '/':
        case '\\':
        case ':':
        case '*':
        case '?':
        case '"':
        case '<':
        case '>':
        case '|':
            return true;
        default:
            break;
        }
    }
    return false;
}

// Returns the length of a trailing `.md` or `.markdown` (case-insensitive), or 0.
qsizetype markdownExtensionLength(QStringView value) noexcept {
    if (value.endsWith(u".markdown", Qt::CaseInsensitive)) {
        return 9;
    }
    if (value.endsWith(u".md", Qt::CaseInsensitive)) {
        return 3;
    }
    return 0;
}

}  // namespace

QString documentAssistSystemPrompt() {
    return QStringLiteral(
        "You are a writing assistant inside NodeTool's document editor. The author selected a passage of a Markdown document and gave an instruction about it.\n"
        "Treat the passage as part of the whole document: weigh its purpose, its structure and the text around the passage.\n"
        "Keep the author's voice. Write in the language of the document unless the instruction says otherwise.\n"
        "Use mode \"replace\" when the instruction asks for a change to the passage. Then <text> holds only the replacement for the selected text, as plain text with inline Markdown.\n"
        "Use mode \"note\" when the instruction is a question or a check. Then <text> holds the answer in at most 150 words.\n"
        "\n"
        "Reply in exactly this format and nothing else:\n"
        "<mode>replace</mode> or <mode>note</mode>\n"
        "<text>...</text>\n"
        "<why>one short sentence</why>");
}

QString buildDocumentAssistPrompt(const DocumentAssistRequest& request) {
    return QStringLiteral("## Document\n") + request.markdown
        + QStringLiteral("\n\n## Selected text\n") + request.selection
        + QStringLiteral("\n\n## Instruction\n") + jsTrim(request.instruction);
}

QString buildAssistFollowUp(const QString& instruction) {
    return QStringLiteral("Follow-up instruction: ") + jsTrim(instruction)
        + QStringLiteral("\nReply in the same format.");
}

AssistReply parseAssistReply(const QString& raw, AssistSelectionMode selectionMode) {
    static const QRegularExpression kThinkPattern(
        QStringLiteral("<think>.*?</think>"),
        QRegularExpression::CaseInsensitiveOption | QRegularExpression::DotMatchesEverythingOption);
    static const QRegularExpression kModePattern(
        QStringLiteral("<mode>\\s*(replace|note)"),
        QRegularExpression::CaseInsensitiveOption);
    static const QRegularExpression kOpenTagPrefixPattern(
        QStringLiteral("^\\s*<[A-Za-z0-9_]*\\z"));
    static const QRegularExpression kModePrefixPattern(
        QStringLiteral("^\\s*<mode"),
        QRegularExpression::CaseInsensitiveOption);

    QString cleaned = raw;
    cleaned.remove(kThinkPattern);
    cleaned = jsTrim(cleaned);

    const QRegularExpressionMatch modeMatch = kModePattern.match(cleaned);
    const std::optional<QString> modeStr = modeMatch.hasMatch()
        ? std::optional<QString>(modeMatch.captured(1).toLower())
        : std::nullopt;
    const std::optional<QString> text = betweenTag(cleaned, u"text");
    const std::optional<QString> why = betweenTag(cleaned, u"why");

    const bool tagged = modeStr.has_value()
        || kOpenTagPrefixPattern.match(cleaned).hasMatch()
        || kModePrefixPattern.match(cleaned).hasMatch();

    const AssistReplyMode replyMode =
        (modeStr.has_value() && *modeStr == u"replace" && selectionMode == AssistSelectionMode::Single)
        ? AssistReplyMode::Replace
        : AssistReplyMode::Note;

    const QString replyText = text.has_value() ? jsTrim(*text) : (tagged ? QString() : cleaned);
    const QString replyWhy = why.has_value() ? jsTrim(*why) : QString();

    return AssistReply{replyMode, replyText, replyWhy};
}

AssistReply parseDocumentAssistReply(const QString& raw) {
    return parseAssistReply(raw, AssistSelectionMode::Single);
}

bool isValidDocumentTitle(const QString& rawInput) {
    if (hasControlCharacter(rawInput)) {
        return false;
    }
    const QString trimmed = jsTrim(rawInput);
    if (isReservedSegment(trimmed)) {
        return false;
    }
    if (hasInvalidFilenameChar(trimmed)) {
        return false;
    }
    const qsizetype extLen = markdownExtensionLength(trimmed);
    const QString stem = jsTrim(trimmed.left(trimmed.size() - extLen));
    if (isReservedSegment(stem)) {
        return false;
    }
    return true;
}

DocumentFilenameParts splitDocumentFilename(const QString& name) {
    const QString trimmed = jsTrim(name);
    const qsizetype extLen = markdownExtensionLength(trimmed);
    if (extLen > 0) {
        return DocumentFilenameParts{
            trimmed.left(trimmed.size() - extLen),
            trimmed.right(extLen),
        };
    }
    return DocumentFilenameParts{
        trimmed,
        QStringLiteral(".md"),
    };
}

QString commitDocumentFilename(const QString& rawInput, const QString& originalExtension) {
    if (!isValidDocumentTitle(rawInput)) {
        return {};
    }
    const QString trimmed = jsTrim(rawInput);
    if (markdownExtensionLength(trimmed) > 0) {
        return trimmed;
    }
    const QString ext = originalExtension.isEmpty() ? QStringLiteral(".md") : originalExtension;
    return trimmed + ext;
}

}  // namespace nt::document_editor
