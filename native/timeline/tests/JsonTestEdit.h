#pragma once

// Tests only. The registry holds typed edits, and no registered edit runs on
// the JSON document. A test fixture that writes the document as JSON wraps its
// function here: the typed edit converts the root, runs the function and
// reconciles the result, so an unchanged clip keeps its box.

#include "app/EditRegistry.h"
#include "model/DocumentEdit.h"

#include <QJsonObject>

#include <utility>

namespace nt::test {

template <typename Fn>
nt::app::Edit jsonTestEdit(Fn fn) {
    return nt::app::Edit([fn = std::move(fn)](const nt::schema::Root& root, const QJsonObject& payload) -> nt::app::EditResult {
        const QJsonObject before = root ? root->toJson() : QJsonObject{};
        const QJsonObject after = fn(before, payload);
        if (after == before) { return {}; }
        return {nt::app::parseAndReconcileFromRaw(root, before, after), {}};
    });
}

}  // namespace nt::test
