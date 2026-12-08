#pragma once

#include <optional>
#include <utility>
#include <variant>

namespace nodetool::daemon::wire {

// A value or a typed error, shaped like std::expected (C++23) for this C++20 target.
// One owning thread until moved to another thread.
template<class T, class E> class [[nodiscard]] Expected {
public:
    Expected(T value) : m_value(std::in_place_index<0>, std::move(value)) {}
    Expected(E error) : m_value(std::in_place_index<1>, std::move(error)) {}
    bool has_value() const noexcept { return m_value.index() == 0; }
    explicit operator bool() const noexcept { return has_value(); }
    T& value() & { return std::get<0>(m_value); }
    const T& value() const & { return std::get<0>(m_value); }
    T&& value() && { return std::get<0>(std::move(m_value)); }
    const E& error() const { return std::get<1>(m_value); }
private:
    std::variant<T, E> m_value;
};

// One owning thread until moved to another thread.
template<class E> class [[nodiscard]] Expected<void, E> {
public:
    Expected() = default;
    Expected(E error) : m_error(std::in_place, std::move(error)) {}
    bool has_value() const noexcept { return !m_error.has_value(); }
    explicit operator bool() const noexcept { return has_value(); }
    const E& error() const { return *m_error; }
private:
    std::optional<E> m_error;
};

} // namespace nodetool::daemon::wire
