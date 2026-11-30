#pragma once
#include "model/DocumentEdit.h"
#include "model/TimelineTypes.h"
#include "model/ChangeSet.h"

#include <QDebug>
#include <QHash>
#include <QJsonArray>
#include <QJsonObject>
#include <QList>

#include <cstddef>
#include <functional>
#include <source_location>
#include <type_traits>
#include <utility>

namespace nt::app {

// The legacy JSON entry of a typed edit. Returns `raw` with only the clips
// and top-level keys that the edit changed: an unchanged clip keeps its raw
// JSON, so a caller that compares raw objects sees no default fields appear.
// It converts the whole document twice, so new code calls the typed entry.
// The decode is lossless and does not normalize (D2): a changed clip gets no
// default field that the edit did not write, as the JSON edit gave none.
template <typename Fn>
QJsonObject applyTypedToRaw(QJsonObject raw, Fn&& typed) {
    const auto root = std::make_shared<const schema::Document>(schema::Document::fromJson(raw));
    const EditResult res = typed(root);
    if (!res.root) { return raw; }
    const QJsonObject before = root->toJson();
    const QJsonObject after = res.root->toJson();
    const QJsonArray rawClips = raw.value(QLatin1StringView("clips")).toArray();
    if (static_cast<std::size_t>(rawClips.size()) != root->clips.size()) { return after; }
    for (auto it = after.begin(); it != after.end(); ++it) {
        if (it.key() != u"clips" && before.value(it.key()) != it.value()) { raw.insert(it.key(), it.value()); }
    }
    for (auto it = before.begin(); it != before.end(); ++it) {
        if (!after.contains(it.key())) { raw.remove(it.key()); }
    }
    // An unchanged clip keeps its box, also when an insert or a delete moves its index.
    // Match each box by its address, so the clip keeps its raw bytes.
    QHash<const schema::TimelineClip*, qsizetype> rawIndex;
    rawIndex.reserve(rawClips.size());
    for (std::size_t i = 0; i < root->clips.size(); ++i) { rawIndex.insert(&root->clips[i].get(), static_cast<qsizetype>(i)); }
    QJsonArray clips;
    for (const auto& box : res.root->clips) {
        const auto kept = rawIndex.constFind(&box.get());
        clips.append(kept != rawIndex.cend() ? rawClips[*kept] : QJsonValue(box->toJson()));
    }
    if (clips != rawClips) { raw.insert(QStringLiteral("clips"), clips); }
    return raw;
}

// The built-in clip edits register this callable, so a caller can tell one
// from a replacement registered under the same name.
struct BuiltinClipEdit {
    QString name;
    EditResult (*applyTyped)(const QString&, const schema::Root&, const QJsonObject&) = nullptr;

    QJsonObject operator()(QJsonObject raw, const QJsonObject& payload) const {
        if (applyTyped) {
            return applyTypedToRaw(std::move(raw), [&](const schema::Root& root) { return applyTyped(name, root, payload); });
        }
        return raw;
    }
};

namespace detail {
template <typename F>
concept NonTemplateCallOp = requires { &std::decay_t<F>::operator(); };

template <typename F>
constexpr bool isTypedEditCallable() {
    using Decayed = std::decay_t<F>;
    if constexpr (std::is_pointer_v<Decayed> || std::is_function_v<std::remove_reference_t<F>> || NonTemplateCallOp<Decayed>) {
        return std::is_invocable_r_v<EditResult, F, const schema::Root&, const QJsonObject&>;
    }
    return false;
}
}  // namespace detail

// Registry edit callable: a typed edit, `EditResult(const schema::Root&, const QJsonObject&)`.
// No registered edit runs on the JSON document. JSON stays at the boundary:
// the payload, and the legacy entry below for tests and the JSON op layer.
class Edit {
public:
    Edit() = default;
    Edit(std::nullptr_t) {}

    Edit(const BuiltinClipEdit& builtin) : m_isBuiltin(true) {
        if (builtin.applyTyped) {
            m_typed = [builtin](const schema::Root& root, const QJsonObject& payload) {
                return builtin.applyTyped(builtin.name, root, payload);
            };
        }
    }

    template <typename F>
        requires (!std::is_same_v<std::decay_t<F>, Edit> &&
                  !std::is_same_v<std::decay_t<F>, BuiltinClipEdit> &&
                  !std::is_same_v<std::decay_t<F>, std::nullptr_t> &&
                  detail::isTypedEditCallable<F>())
    Edit(F&& fn) : m_typed(std::forward<F>(fn)) {}

    explicit operator bool() const { return static_cast<bool>(m_typed); }
    // Every edit is typed. tst_assistantcommands jsonEditAdapterRatchet reads this.
    bool isTyped() const { return static_cast<bool>(m_typed); }
    bool isBuiltin() const { return m_isBuiltin; }

    // Typed entry point.
    EditResult operator()(const schema::Root& root, const QJsonObject& payload) const {
        if (!m_typed) { return {}; }
        return m_typed(root, payload);
    }

    // Legacy JSON entry point for tests and the JSON op layer that call `findEdit(name)(raw, payload)`.
    // It converts the whole document: new code calls the typed entry.
    QJsonObject operator()(QJsonObject raw, const QJsonObject& payload) const {
        if (!m_typed) { return raw; }
        return applyTypedToRaw(std::move(raw), [&](const schema::Root& root) { return m_typed(root, payload); });
    }

private:
    TypedEdit m_typed;
    bool m_isBuiltin = false;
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
}  // namespace detail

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

inline bool isBuiltinEdit(const Edit& edit) { return edit && edit.isBuiltin(); }

inline Edit findEdit(const QString& name) {
    const auto override = editOverrides().constFind(name);
    return override != editOverrides().cend() ? *override : edits().value(name);
}

}  // namespace nt::app
