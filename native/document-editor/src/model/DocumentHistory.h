#pragma once
// Unified document-level undo/redo stack for NodeTool.DocumentEditor.
//
// Thread affinity: UI thread only.

#include "core/MarkdownBlocks.h"

#include <QString>
#include <QtGlobal>
#include <deque>
#include <functional>
#include <optional>

namespace nt::document_editor {

// Snapshot of the document state recorded before an edit.
// Thread affinity: thread-safe value type.
struct HistorySnapshot {
    MarkdownBlockDocument document;
    QString activeBlockId;
    int cursorOffset = 0;

    bool operator==(const HistorySnapshot &) const = default;
};

// Unified undo/redo stack with 500 ms same-key typing coalescing and 100-step
// cap (matching documentHistory.ts).
// Thread affinity: UI thread only.
class DocumentHistory {
public:
    static constexpr int kHistoryLimit = 100;
    static constexpr qint64 kCoalesceWindowMs = 500;

    DocumentHistory() = default;

    void push(const HistorySnapshot &prevSnapshot, const QString &coalesceKey, qint64 nowMs);
    std::optional<HistorySnapshot> undo(const HistorySnapshot &currentSnapshot);
    std::optional<HistorySnapshot> redo(const HistorySnapshot &currentSnapshot);
    void clear();

    bool canUndo() const noexcept { return !m_past.empty(); }
    bool canRedo() const noexcept { return !m_future.empty(); }
    int undoCount() const noexcept { return static_cast<int>(m_past.size()); }
    int redoCount() const noexcept { return static_cast<int>(m_future.size()); }

    void rebase(const std::function<HistorySnapshot(const HistorySnapshot &)> &fn);

private:
    std::deque<HistorySnapshot> m_past;
    std::deque<HistorySnapshot> m_future;
    QString m_coalesceKey;
    qint64 m_coalesceAtMs = 0;
};

}  // namespace nt::document_editor
