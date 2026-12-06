#pragma once
// Document selection assistant prompt/reply formatting and document title
// filename validation: C++20 port of
// C++20 port of documentAssist.ts,
// parseAssistReply from storyboardTextAssist.ts, and filename helpers from
// DocumentTitleHeader.tsx.
//
// Thread affinity: thread-safe. All types are pure value types and all
// functions are pure with no mutable shared state.

#include <QString>

namespace nt::document_editor {

enum class AssistSelectionMode {
    Single,
    Multi,
};

enum class AssistReplyMode {
    Replace,
    Note,
};

// Parsed reply from the selection assistant.
// Thread affinity: thread-safe value type.
struct AssistReply {
    AssistReplyMode mode = AssistReplyMode::Note;
    QString text;
    QString why;

    bool operator==(const AssistReply&) const = default;
};

// Input for building the first selection-assist user turn.
// Thread affinity: thread-safe value type.
struct DocumentAssistRequest {
    QString markdown;
    QString selection;
    QString instruction;

    bool operator==(const DocumentAssistRequest&) const = default;
};

// System prompt for the document editor selection assistant.
QString documentAssistSystemPrompt();

// The user turn of the first selection-assist request.
QString buildDocumentAssistPrompt(const DocumentAssistRequest& request);

// Follow-up turn: refine the previous answer.
QString buildAssistFollowUp(const QString& instruction);

// Parse a (possibly still streaming) selection assistant reply.
AssistReply parseAssistReply(
    const QString& raw,
    AssistSelectionMode selectionMode = AssistSelectionMode::Single);

// Convenience wrapper matching parseDocumentAssistReply (single selection mode).
AssistReply parseDocumentAssistReply(const QString& raw);

// Result of splitting a Markdown filename into stem and extension.
// Thread affinity: thread-safe value type.
struct DocumentFilenameParts {
    QString stem;
    QString extension;

    bool operator==(const DocumentFilenameParts&) const = default;
};

// Validate a proposed document title before renaming.
bool isValidDocumentTitle(const QString& rawInput);

// Split a Markdown filename into its display stem and trailing extension.
DocumentFilenameParts splitDocumentFilename(const QString& name);

// Re-attach the original Markdown extension when omitted. Returns "" if invalid.
QString commitDocumentFilename(
    const QString& rawInput,
    const QString& originalExtension = QStringLiteral(".md"));

}  // namespace nt::document_editor
