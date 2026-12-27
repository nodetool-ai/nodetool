#pragma once

#include "app/EditRegistry.h"
#include "model/TimelineModel.h"

#include <exception>
#include <utility>

namespace nt::edit {

// UI thread only. Resolve existing commands against a private root, then queue one
// guarded history entry. The service remains the publisher of persisted state.
class ServiceEditSequence {
public:
    explicit ServiceEditSequence(schema::Root before) : m_before(std::move(before)), m_after(m_before) {}

    bool append(const QString& name, const QJsonObject& payload) {
        const auto edit = app::findEdit(name);
        if (!edit || !m_after) { return false; }
        try {
            const auto next = app::validatedEdit(m_after, edit(m_after, payload));
            if (!next) { return false; }
            m_edits.append(QJsonObject{{"name", name}, {"payload", payload}});
            m_after = next;
            return true;
        } catch (const std::exception&) {
            return false;
        }
    }

    const schema::Root& root() const { return m_after; }

    bool commit(TimelineModel& timeline, const QString& label) const {
        return timeline.applyServiceGesture(m_edits, label, m_before, m_after, {}) != 0;
    }

private:
    schema::Root m_before;
    schema::Root m_after;
    QJsonArray m_edits;
};

} // namespace nt::edit
