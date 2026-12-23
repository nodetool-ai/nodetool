#pragma once

#include "app/EditRegistry.h"
#include "edit/SplitSelectionEdit.h"
#include "edit/StructureEdits.h"

namespace nt::app {

// Use the typed split when the editor has no registration for it.
inline schema::Root resolveSplitEdit(const QString& name, const schema::Root& before, const QJsonObject& payload) {
    if (const auto edit = findEdit(name)) {
        const auto after = edit(before, payload).root;
        return after ? after : before;
    }

    schema::Root after;
    if (name == u"splitClipAtTime") {
        after = edit::structural::splitAtTime(before, payload).root;
    } else if (name == u"splitSelectedAtPlayhead") {
        after = edit::structural::splitSelectedAtPlayhead(before, payload).root;
    }
    return after ? after : before;
}

}  // namespace nt::app
