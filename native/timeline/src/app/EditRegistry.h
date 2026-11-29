#pragma once
#include "model/TimelineTypes.h"
#include "model/ChangeSet.h"
#include <QDebug>
#include <QHash>
#include <QJsonObject>
#include <QList>
#include <cstddef>
#include <functional>
#include <source_location>
#include <vector>

namespace nt::app {
using Edit = std::function<QJsonObject(QJsonObject, const QJsonObject&)>;
// Reversible typed delta for one MIDI clip's notes array.
struct ClipNoteDelta {
    struct Updated {
        std::size_t index = 0; // Index in the `before` note array.
        nt::MidiNote before;
        nt::MidiNote after;
    };
    struct Removed {
        std::size_t index = 0; // Strictly ascending index in the `before` note array.
        nt::MidiNote note;
    };
    QString clipId;
    std::size_t beforeCount = 0;
    std::size_t afterCount = 0;
    std::vector<Updated> updated; // Sorted ascending by `index`, disjoint from `removed`.
    std::vector<Removed> removed; // Sorted ascending by `index`.
    std::vector<nt::MidiNote> added; // Appended at the end of `after`.
};
// UI-thread edit result. Snapshots share immutable note arrays with undo and render readers.
struct TypedEditResult {
    std::shared_ptr<const nt::Timeline> snapshot;
    ChangeSet changes;
    std::vector<ClipNoteDelta> noteDeltas;
};
using TypedEdit = std::function<TypedEditResult(const nt::Timeline&, const QJsonObject&)>;
struct RegisteredTypedEdit {
    Edit json;
    TypedEdit typed;
    QJsonObject operator()(QJsonObject raw, const QJsonObject& payload) const { return json(std::move(raw), payload); }
};
struct EditRegistration {
    QString name;
    QString registrar;
    bool override = false;
};
struct EditRefusal {
    EditRegistration attempted;
    QString existingRegistrar;
    QString reason;
};
namespace detail {
inline QList<EditRegistration>& registrations() {
    // native-rules #14: static mutable registry
    static QList<EditRegistration> value;
    return value;
}
inline QList<EditRefusal>& refusals() {
    // native-rules #14: static mutable registry
    static QList<EditRefusal> value;
    return value;
}
inline QString registrar(const std::source_location& location) {
    auto file = QString::fromUtf8(location.file_name());
    file.replace('\\', '/');
    const auto src = file.lastIndexOf("/src/");
    if (src >= 0) {
        file = file.mid(src + 1);
    }
    return file + ':' + QString::number(location.line());
}
inline bool recordEdit(const QString& name, const Edit& edit, bool override, bool duplicate,
                       const std::source_location& location) {
    const EditRegistration attempt{name, registrar(location), override};
    if (!name.isEmpty() && edit && !duplicate) {
        registrations().append(attempt);
        return true;
    }
    QString existing;
    for (const auto& record : registrations()) {
        if (record.name == name && record.override == override) {
            existing = record.registrar;
            break;
        }
    }
    const QString reason = name.isEmpty() ? "empty name" : !edit ? "empty edit" : "duplicate";
    refusals().append({attempt, existing, reason});
    qWarning().noquote() << "Refused edit:" << name << "from" << attempt.registrar
                         << "existing:" << existing << "reason:" << reason;
    return false;
}
} // namespace detail
inline const QList<EditRegistration>& editRegistrations() { return detail::registrations(); }
inline const QList<EditRefusal>& editRefusals() { return detail::refusals(); }
inline QHash<QString, Edit>& edits() {
    // native-rules #14: static mutable registry
    static QHash<QString, Edit> value;
    return value;
}
inline QHash<QString, Edit>& editOverrides() {
    // native-rules #14: static mutable registry
    static QHash<QString, Edit> value;
    return value;
}
inline bool overrideEdit(const QString& name, Edit edit,
                         std::source_location location = std::source_location::current()) {
    if (!detail::recordEdit(name, edit, true, editOverrides().contains(name), location)) {
        return false;
    }
    editOverrides().insert(name, std::move(edit));
    return true;
}
inline bool registerEdit(const QString& name, Edit edit,
                         std::source_location location = std::source_location::current()) {
    if (!detail::recordEdit(name, edit, false, edits().contains(name), location)) {
        return false;
    }
    edits().insert(name, std::move(edit));
    return true;
}
// The built-in clip edits register this callable, so a caller can tell one
// from a replacement registered under the same name.
struct BuiltinClipEdit {
    QString name;
    QJsonObject (*apply)(const QString&, QJsonObject, const QJsonObject&);
    QJsonObject operator()(QJsonObject raw, const QJsonObject& payload) const { return apply(name, std::move(raw), payload); }
};
inline bool isBuiltinEdit(const Edit& edit) { return edit && edit.target<BuiltinClipEdit>() != nullptr; }
inline Edit findEdit(const QString& name) {
    const auto override = editOverrides().constFind(name);
    return override != editOverrides().cend() ? *override : edits().value(name);
}
}
