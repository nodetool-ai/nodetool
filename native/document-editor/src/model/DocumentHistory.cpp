#include "model/DocumentHistory.h"

namespace nt::document_editor {

void DocumentHistory::push(
    const HistorySnapshot &prevSnapshot,
    const QString &coalesceKey,
    qint64 nowMs) {
    const bool fold = !coalesceKey.isEmpty() && m_coalesceKey == coalesceKey &&
                      (nowMs - m_coalesceAtMs) < kCoalesceWindowMs && !m_past.empty();
    if (fold) {
        m_future.clear();
        m_coalesceAtMs = nowMs;
        return;
    }

    while (static_cast<int>(m_past.size()) >= kHistoryLimit) {
        m_past.pop_front();
    }
    m_past.push_back(prevSnapshot);
    m_future.clear();
    m_coalesceKey = coalesceKey;
    m_coalesceAtMs = coalesceKey.isEmpty() ? 0 : nowMs;
}

std::optional<HistorySnapshot> DocumentHistory::undo(const HistorySnapshot &currentSnapshot) {
    if (m_past.empty()) {
        return std::nullopt;
    }
    HistorySnapshot restored = std::move(m_past.back());
    m_past.pop_back();
    m_future.push_back(currentSnapshot);
    m_coalesceKey.clear();
    m_coalesceAtMs = 0;
    return restored;
}

std::optional<HistorySnapshot> DocumentHistory::redo(const HistorySnapshot &currentSnapshot) {
    if (m_future.empty()) {
        return std::nullopt;
    }
    HistorySnapshot restored = std::move(m_future.back());
    m_future.pop_back();
    m_past.push_back(currentSnapshot);
    m_coalesceKey.clear();
    m_coalesceAtMs = 0;
    return restored;
}

void DocumentHistory::clear() {
    m_past.clear();
    m_future.clear();
    m_coalesceKey.clear();
    m_coalesceAtMs = 0;
}

void DocumentHistory::rebase(
    const std::function<HistorySnapshot(const HistorySnapshot &)> &fn) {
    if (!fn) {
        return;
    }
    for (auto &snap : m_past) {
        snap = fn(snap);
    }
    for (auto &snap : m_future) {
        snap = fn(snap);
    }
}

}  // namespace nt::document_editor
