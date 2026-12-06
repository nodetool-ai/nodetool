#pragma once

#include <QAbstractListModel>
#include <QByteArray>
#include <QList>
#include <QString>

#include <algorithm>
#include <cstddef>
#include <functional>
#include <string>
#include <string_view>
#include <type_traits>
#include <unordered_set>
#include <utility>
#include <vector>

namespace nodetool::qt {

// Immutable summary of an incremental list diff.
struct ListDiffResult {
    int inserted = 0;
    int removed = 0;
    int moved = 0;
    int updated = 0;
    bool reset = false;

    [[nodiscard]] bool changed() const noexcept {
        return reset || inserted > 0 || removed > 0 || moved > 0 || updated > 0;
    }
    [[nodiscard]] explicit operator bool() const noexcept { return changed(); }
};

// Owning-thread-only callbacks bridging applyListDiff to a QAbstractListModel's
// protected model-change hooks.
struct ListModelCallbacks {
    std::function<void(int first, int last)> beginInsertRows;
    std::function<void()> endInsertRows;
    std::function<void(int first, int last)> beginRemoveRows;
    std::function<void()> endRemoveRows;
    std::function<bool(int sourceFirst, int sourceLast, int destinationChild)> beginMoveRows;
    std::function<void()> endMoveRows;
    std::function<void(int row, const QList<int>& roles)> emitDataChanged;
    std::function<void()> beginResetModel;
    std::function<void()> endResetModel;
};

namespace detail {

template <class T, class KeyFn>
using KeyType = std::remove_cvref_t<std::invoke_result_t<KeyFn&, const T&>>;

// Convert non-owning view/pointer key types into owning value types so sets
// built during diffing never dangle when `current` reallocates or `next` moves.
template <class K>
struct OwningKey {
    using type = K;
};

template <class CharT, class Traits>
struct OwningKey<std::basic_string_view<CharT, Traits>> {
    using type = std::basic_string<CharT, Traits>;
};

template <>
struct OwningKey<QStringView> {
    using type = QString;
};

template <>
struct OwningKey<QByteArrayView> {
    using type = QByteArray;
};

template <>
struct OwningKey<QLatin1StringView> {
    using type = QString;
};

template <>
struct OwningKey<const char*> {
    using type = std::string;
};

template <>
struct OwningKey<char*> {
    using type = std::string;
};

template <class K>
using OwningKeyT = typename OwningKey<std::remove_cvref_t<K>>::type;

template <class K>
[[nodiscard]] OwningKeyT<K> toOwningKey(K&& key) {
    using Decayed = std::remove_cvref_t<K>;
    if constexpr (std::is_same_v<Decayed, QStringView>) {
        return key.toString();
    } else if constexpr (std::is_same_v<Decayed, QByteArrayView>) {
        return key.toByteArray();
    } else if constexpr (std::is_same_v<Decayed, QLatin1StringView>) {
        return QString(key);
    } else if constexpr (std::is_same_v<Decayed, const char*> || std::is_same_v<Decayed, char*>) {
        return key != nullptr ? std::string(key) : std::string{};
    } else {
        return OwningKeyT<K>(std::forward<K>(key));
    }
}

template <class K>
struct TransparentKeyHash : std::hash<K> {};

template <class CharT, class Traits>
struct TransparentKeyHash<std::basic_string<CharT, Traits>> {
    using is_transparent = void;
    using View = std::basic_string_view<CharT, Traits>;
    [[nodiscard]] std::size_t operator()(View sv) const noexcept {
        return std::hash<View>{}(sv);
    }
    [[nodiscard]] std::size_t operator()(const std::basic_string<CharT, Traits>& s) const noexcept {
        return std::hash<View>{}(s);
    }
    [[nodiscard]] std::size_t operator()(const CharT* s) const noexcept {
        return std::hash<View>{}(s != nullptr ? View(s) : View{});
    }
};

template <class K>
struct TransparentKeyEqual : std::equal_to<K> {};

template <class CharT, class Traits>
struct TransparentKeyEqual<std::basic_string<CharT, Traits>> {
    using is_transparent = void;
    using View = std::basic_string_view<CharT, Traits>;
    [[nodiscard]] static View asView(View sv) noexcept { return sv; }
    [[nodiscard]] static View asView(const std::basic_string<CharT, Traits>& s) noexcept { return s; }
    [[nodiscard]] static View asView(const CharT* s) noexcept { return s != nullptr ? View(s) : View{}; }
    template <class A, class B>
    [[nodiscard]] bool operator()(const A& a, const B& b) const noexcept {
        return asView(a) == asView(b);
    }
};

template <class K>
using KeySet = std::unordered_set<
    OwningKeyT<K>,
    TransparentKeyHash<OwningKeyT<K>>,
    TransparentKeyEqual<OwningKeyT<K>>>;

template <class H, class = void>
inline constexpr bool kIsTransparentHash = false;

template <class H>
inline constexpr bool kIsTransparentHash<H, std::void_t<typename H::is_transparent>> = true;

template <class K>
[[nodiscard]] decltype(auto) asLookupKey(const K& key) {
    using Decayed = std::remove_cvref_t<K>;
    using Owned = OwningKeyT<Decayed>;
    if constexpr (std::is_same_v<Decayed, Owned> || kIsTransparentHash<TransparentKeyHash<Owned>>) {
        return (key);
    } else {
        return toOwningKey(key);
    }
}

template <class A, class B>
[[nodiscard]] bool keysEqual(const A& a, const B& b) {
    using DA = std::remove_cvref_t<A>;
    using DB = std::remove_cvref_t<B>;
    if constexpr ((std::is_same_v<DA, const char*> || std::is_same_v<DA, char*>)
                  && (std::is_same_v<DB, const char*> || std::is_same_v<DB, char*>)) {
        const std::string_view sa = a != nullptr ? std::string_view(a) : std::string_view{};
        const std::string_view sb = b != nullptr ? std::string_view(b) : std::string_view{};
        return sa == sb;
    } else {
        return a == b;
    }
}

template <class T, class KeyFn>
bool hasUniqueKeys(const std::vector<T>& items, KeyFn& keyOf) {
    KeySet<KeyType<T, KeyFn>> seen;
    seen.reserve(items.size());
    for (const auto& item : items) {
        if (!seen.insert(toOwningKey(keyOf(item))).second) {
            return false;
        }
    }
    return true;
}

} // namespace detail

// Incrementally updates `current` to match `next` by stable key, emitting only
// the minimal row insert, remove, move, and dataChanged notifications through `ops`.
//
// `diffRoles(oldItem, newItem)` returns a pair `{changed, roles}` where `changed`
// indicates whether the item's payload differs and `roles` lists the changed Qt
// roles (empty QList<int> means all roles).
//
// Falls back to beginResetModel/endResetModel only when keys are not unique.
template <class T, class KeyFn, class DiffRolesFn>
ListDiffResult applyListDiffWithRoles(
    std::vector<T>& current,
    std::vector<T> next,
    KeyFn&& keyOf,
    DiffRolesFn&& diffRoles,
    const ListModelCallbacks& ops) {
    using RawKey = detail::KeyType<T, KeyFn>;
    ListDiffResult result;

    if (current.empty() && next.empty()) {
        return result;
    }
    if (next.empty()) {
        const auto count = static_cast<int>(current.size());
        ops.beginRemoveRows(0, count - 1);
        current.clear();
        ops.endRemoveRows();
        result.removed = count;
        return result;
    }
    if (current.empty()) {
        const auto count = static_cast<int>(next.size());
        ops.beginInsertRows(0, count - 1);
        current = std::move(next);
        ops.endInsertRows();
        result.inserted = count;
        return result;
    }

    if (!detail::hasUniqueKeys(current, keyOf) || !detail::hasUniqueKeys(next, keyOf)) {
        ops.beginResetModel();
        current = std::move(next);
        ops.endResetModel();
        result.reset = true;
        return result;
    }

    detail::KeySet<RawKey> wanted;
    wanted.reserve(next.size());
    for (const auto& item : next) {
        wanted.insert(detail::toOwningKey(keyOf(item)));
    }

    // 1. Remove departed items in contiguous runs from back to front.
    for (auto i = static_cast<std::ptrdiff_t>(current.size()) - 1; i >= 0;) {
        if (wanted.contains(detail::asLookupKey(keyOf(current[static_cast<std::size_t>(i)])))) {
            --i;
            continue;
        }
        auto first = i;
        while (first > 0 && !wanted.contains(detail::asLookupKey(keyOf(current[static_cast<std::size_t>(first - 1)])))) {
            --first;
        }
        ops.beginRemoveRows(static_cast<int>(first), static_cast<int>(i));
        current.erase(current.begin() + first, current.begin() + i + 1);
        ops.endRemoveRows();
        result.removed += static_cast<int>(i - first + 1);
        i = first - 1;
    }

    // 2. Insert new items, move reordered blocks, and update changed items.
    detail::KeySet<RawKey> present;
    present.reserve(next.size());
    for (const auto& item : current) {
        present.insert(detail::toOwningKey(keyOf(item)));
    }

    for (std::size_t i = 0; i < next.size(); ++i) {
        decltype(auto) nextKey = keyOf(next[i]);
        if (!present.contains(detail::asLookupKey(nextKey))) {
            std::size_t last = i;
            while (last + 1 < next.size() && !present.contains(detail::asLookupKey(keyOf(next[last + 1])))) {
                ++last;
            }
            ops.beginInsertRows(static_cast<int>(i), static_cast<int>(last));
            current.reserve(current.size() + (last - i + 1));
            for (std::size_t k = i; k <= last; ++k) {
                present.insert(detail::toOwningKey(keyOf(next[k])));
            }
            current.insert(
                current.begin() + static_cast<std::ptrdiff_t>(i),
                std::make_move_iterator(next.begin() + static_cast<std::ptrdiff_t>(i)),
                std::make_move_iterator(next.begin() + static_cast<std::ptrdiff_t>(last + 1)));
            ops.endInsertRows();
            result.inserted += static_cast<int>(last - i + 1);
            i = last;
            continue;
        }

        if (!detail::keysEqual(keyOf(current[i]), nextKey)) {
            std::size_t from = i + 1;
            while (from < current.size() && !detail::keysEqual(keyOf(current[from]), nextKey)) {
                ++from;
            }
            std::size_t len = 1;
            while (from + len < current.size()
                   && i + len < next.size()
                   && detail::keysEqual(keyOf(current[from + len]), keyOf(next[i + len]))) {
                ++len;
            }
            if (ops.beginMoveRows(
                    static_cast<int>(from),
                    static_cast<int>(from + len - 1),
                    static_cast<int>(i))) {
                std::rotate(
                    current.begin() + static_cast<std::ptrdiff_t>(i),
                    current.begin() + static_cast<std::ptrdiff_t>(from),
                    current.begin() + static_cast<std::ptrdiff_t>(from + len));
                ops.endMoveRows();
                result.moved += static_cast<int>(len);
            }
        }

        const auto [itemChanged, roles] = diffRoles(current[i], next[i]);
        if (itemChanged) {
            current[i] = std::move(next[i]);
            ops.emitDataChanged(static_cast<int>(i), roles);
            ++result.updated;
        }
    }

    return result;
}

// Convenience overload using an equality predicate and an optional fixed role list.
template <class T, class KeyFn, class EqualFn = std::equal_to<>>
ListDiffResult applyListDiff(
    std::vector<T>& current,
    std::vector<T> next,
    KeyFn&& keyOf,
    EqualFn&& equal,
    const ListModelCallbacks& ops,
    const QList<int>& changedRoles = {}) {
    return applyListDiffWithRoles(
        current,
        std::move(next),
        std::forward<KeyFn>(keyOf),
        [&equal, &changedRoles](const T& oldItem, const T& newItem) -> std::pair<bool, QList<int>> {
            if (equal(oldItem, newItem)) {
                return {false, {}};
            }
            return {true, changedRoles};
        },
        ops);
}

// Owning-thread only (QObject affinity).
// Thin typed QAbstractListModel base that stores rows in std::vector<T> and
// applies incremental diffs by stable key without resetting the model.
template <class T>
class TypedListModel : public QAbstractListModel {
public:
    explicit TypedListModel(QObject* parent = nullptr)
        : QAbstractListModel(parent) {}

    [[nodiscard]] int rowCount(const QModelIndex& parent = QModelIndex()) const override {
        return parent.isValid() ? 0 : static_cast<int>(m_items.size());
    }

    [[nodiscard]] const std::vector<T>& items() const noexcept { return m_items; }
    [[nodiscard]] int count() const noexcept { return static_cast<int>(m_items.size()); }
    [[nodiscard]] bool empty() const noexcept { return m_items.empty(); }
    [[nodiscard]] const T& at(int row) const { return m_items.at(static_cast<std::size_t>(row)); }

    template <class KeyFn, class EqualFn = std::equal_to<>>
    ListDiffResult applyDiff(
        std::vector<T> next,
        KeyFn&& keyOf,
        EqualFn&& equal = EqualFn{},
        const QList<int>& changedRoles = {}) {
        return applyListDiff(
            m_items,
            std::move(next),
            std::forward<KeyFn>(keyOf),
            std::forward<EqualFn>(equal),
            makeCallbacks(),
            changedRoles);
    }

    // `diffRoles(oldItem, newItem)` returns `std::pair<bool, QList<int>>`
    // (`{changed, roles}`).
    template <class KeyFn, class DiffRolesFn>
    ListDiffResult applyDiffWithRoles(
        std::vector<T> next,
        KeyFn&& keyOf,
        DiffRolesFn&& diffRoles) {
        return applyListDiffWithRoles(
            m_items,
            std::move(next),
            std::forward<KeyFn>(keyOf),
            std::forward<DiffRolesFn>(diffRoles),
            makeCallbacks());
    }

protected:
    [[nodiscard]] std::vector<T>& mutableItems() noexcept { return m_items; }

private:
    [[nodiscard]] ListModelCallbacks makeCallbacks() {
        return ListModelCallbacks{
            .beginInsertRows = [this](int first, int last) { beginInsertRows(QModelIndex(), first, last); },
            .endInsertRows = [this]() { endInsertRows(); },
            .beginRemoveRows = [this](int first, int last) { beginRemoveRows(QModelIndex(), first, last); },
            .endRemoveRows = [this]() { endRemoveRows(); },
            .beginMoveRows = [this](int sourceFirst, int sourceLast, int destinationChild) {
                return beginMoveRows(QModelIndex(), sourceFirst, sourceLast, QModelIndex(), destinationChild);
            },
            .endMoveRows = [this]() { endMoveRows(); },
            .emitDataChanged = [this](int row, const QList<int>& roles) {
                const QModelIndex idx = index(row, 0);
                emit dataChanged(idx, idx, roles);
            },
            .beginResetModel = [this]() { beginResetModel(); },
            .endResetModel = [this]() { endResetModel(); },
        };
    }

    std::vector<T> m_items;
};

} // namespace nodetool::qt
