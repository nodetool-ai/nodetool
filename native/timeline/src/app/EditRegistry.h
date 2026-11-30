#pragma once
#include "model/DocumentEdit.h"
#include "model/TimelineTypes.h"
#include "model/ChangeSet.h"

#include <QDebug>
#include <QHash>
#include <QJsonArray>
#include <QJsonObject>
#include <QList>

#include <atomic>
#include <cstddef>
#include <functional>
#include <source_location>
#include <type_traits>
#include <utility>

namespace nt::app {

using JsonEdit = std::function<QJsonObject(QJsonObject, const QJsonObject&)>;

inline std::atomic<quint64>& jsonAdapterCounter() {
    // native-rules #14: static mutable diagnostic counter
    static std::atomic<quint64> value{0};
    return value;
}

inline quint64 jsonEditAdapterCount() {
    return jsonAdapterCounter().load(std::memory_order_relaxed);
}

inline void resetJsonEditAdapterCount() {
    jsonAdapterCounter().store(0, std::memory_order_relaxed);
}

// The legacy JSON entry of a typed edit. Returns `raw` with only the clips
// and top-level keys that the edit changed: an unchanged clip keeps its raw
// JSON, so a caller that compares raw objects sees no default fields appear.
// It converts the whole document twice, so new code calls the typed entry.
template <typename Fn>
QJsonObject applyTypedToRaw(QJsonObject raw, Fn&& typed) {
    const auto root = std::make_shared<const schema::Document>(parseAndNormalizeDocument(raw));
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
    QJsonArray clips;
    for (std::size_t i = 0; i < res.root->clips.size(); ++i) {
        const bool same = i < root->clips.size() && &res.root->clips[i].get() == &root->clips[i].get();
        clips.append(same ? rawClips[static_cast<qsizetype>(i)] : QJsonValue(res.root->clips[i]->toJson()));
    }
    if (clips != rawClips) { raw.insert(QStringLiteral("clips"), clips); }
    return raw;
}

// The built-in clip edits register this callable, so a caller can tell one
// from a replacement registered under the same name.
struct BuiltinClipEdit {
    QString name;
    QJsonObject (*applyJson)(const QString&, QJsonObject, const QJsonObject&) = nullptr;
    EditResult (*applyTyped)(const QString&, const schema::Root&, const QJsonObject&) = nullptr;

    QJsonObject operator()(QJsonObject raw, const QJsonObject& payload) const {
        if (applyJson) { return applyJson(name, std::move(raw), payload); }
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

// Registry edit callable. Wraps either a native typed Edit (`EditResult(const schema::Root&, const QJsonObject&)`)
// or a legacy JSON edit adapted through `toJson` -> JSON edit -> `fromJson` -> `reconcile`.
class Edit {
public:
    Edit() = default;
    Edit(std::nullptr_t) {}

    Edit(const BuiltinClipEdit& builtin) : m_isBuiltin(true) {
        if (builtin.applyTyped) {
            m_isTyped = true;
            m_typed = [builtin](const schema::Root& root, const QJsonObject& payload) {
                return builtin.applyTyped(builtin.name, root, payload);
            };
            if (builtin.applyJson) {
                m_json = [builtin](QJsonObject raw, const QJsonObject& payload) {
                    return builtin.applyJson(builtin.name, std::move(raw), payload);
                };
            }
        } else if (builtin.applyJson) {
            initFromJson([builtin](QJsonObject raw, const QJsonObject& payload) {
                return builtin.applyJson(builtin.name, std::move(raw), payload);
            });
        }
    }

    template <typename F>
        requires (!std::is_same_v<std::decay_t<F>, Edit> &&
                  !std::is_same_v<std::decay_t<F>, BuiltinClipEdit> &&
                  !std::is_same_v<std::decay_t<F>, std::nullptr_t> &&
                  detail::isTypedEditCallable<F>())
    Edit(F&& fn) : m_typed(std::forward<F>(fn)), m_isTyped(true) {}

    template <typename F>
        requires (!std::is_same_v<std::decay_t<F>, Edit> &&
                  !std::is_same_v<std::decay_t<F>, BuiltinClipEdit> &&
                  !std::is_same_v<std::decay_t<F>, std::nullptr_t> &&
                  !detail::isTypedEditCallable<F>() &&
                  std::is_invocable_r_v<QJsonObject, F, QJsonObject, const QJsonObject&>)
    Edit(F&& fn) {
        initFromJson(JsonEdit(std::forward<F>(fn)));
    }

    explicit operator bool() const { return static_cast<bool>(m_typed); }
    bool isTyped() const { return m_isTyped; }
    bool isBuiltin() const { return m_isBuiltin; }

    // Typed entry point (primary path).
    EditResult operator()(const schema::Root& root, const QJsonObject& payload) const {
        if (!m_typed) { return {}; }
        return m_typed(root, payload);
    }

    // Typed entry point that reuses TimelineModel's cached derived `raw` for unported JSON edits.
    EditResult applyWithCachedRaw(const schema::Root& root,
                                  const QJsonObject& cachedRaw,
                                  const QJsonObject& payload) const {
        if (!m_typed) { return {}; }
        if (m_isTyped || !m_json) { return m_typed(root, payload); }
        jsonAdapterCounter().fetch_add(1, std::memory_order_relaxed);
        const QJsonObject afterRaw = m_json(cachedRaw, payload);
        if (afterRaw == cachedRaw) { return {}; }
        return {parseAndReconcileFromRaw(root, cachedRaw, afterRaw), {}};
    }

    // Raw JSON invocation for unported edits, allowing callers to instrument
    // the edit function and structural parse phases separately.
    QJsonObject runJson(QJsonObject raw, const QJsonObject& payload) const {
        if (!m_json) { return raw; }
        jsonAdapterCounter().fetch_add(1, std::memory_order_relaxed);
        return m_json(std::move(raw), payload);
    }

    // Legacy JSON compatibility entry point (used by tests & unported callers that call `findEdit(name)(raw, payload)`).
    QJsonObject operator()(QJsonObject raw, const QJsonObject& payload) const {
        if (m_json) { return m_json(std::move(raw), payload); }
        if (!m_typed) { return raw; }
        return applyTypedToRaw(std::move(raw), [&](const schema::Root& root) { return m_typed(root, payload); });
    }

private:
    void initFromJson(JsonEdit fn) {
        if (!fn) { return; }
        m_json = std::move(fn);
        m_isTyped = false;
        m_typed = [json = m_json](const schema::Root& root, const QJsonObject& payload) -> EditResult {
            jsonAdapterCounter().fetch_add(1, std::memory_order_relaxed);
            const QJsonObject beforeRaw = root ? root->toJson() : QJsonObject{};
            const QJsonObject afterRaw = json(beforeRaw, payload);
            if (afterRaw == beforeRaw) { return {}; }
            return {parseAndReconcileFromRaw(root, beforeRaw, afterRaw), {}};
        };
    }

    TypedEdit m_typed;
    JsonEdit m_json;
    bool m_isTyped = false;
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
