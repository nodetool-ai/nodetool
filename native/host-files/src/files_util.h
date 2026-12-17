#pragma once

// Helpers shared by the Files implementations. Internal to nodetool_host_files.

#include <nodetool/core/result.h>

#include <nlohmann/json.hpp>

#include <functional>
#include <memory>
#include <stop_token>
#include <string>

namespace nodetool::files::detail {

using Json = nlohmann::json;

template<class T> Op<T> failed(Error error) {
    Completion<T> completion;
    auto op = completion.operation();
    completion.complete(std::move(error));
    return op;
}

template<class T> Op<T> done(Result<T> value) {
    Completion<T> completion;
    auto op = completion.operation();
    completion.complete(std::move(value));
    return op;
}

inline Error unsupported(std::string_view method) {
    return Error{Errc::Unsupported, "this host does not serve " + std::string(method), std::string(method)};
}

// Runs `map(result, out)` on the thread that completes `op`. A stop of `out`
// cancels `op`. `map` must not block.
template<class A, class B, class F> void link(Op<A> op, Completion<B> out, F map) {
    using Callback = std::stop_callback<std::function<void()>>;
    // Shared by the forward callback and the stop callback, which end in either order.
    auto holder = std::make_shared<std::unique_ptr<Callback>>();
    auto inner = std::move(op).forward([out, holder, map = std::move(map)](Result<A> value) mutable {
        map(std::move(value), out);
    });
    *holder = std::make_unique<Callback>(out.stopToken(), std::function<void()>([inner] {
        if (auto state = inner.lock()) state->cancel(false);
    }));
}

// Forwards `op` into `out` unchanged.
template<class T> void forwardInto(Op<T> op, Completion<T> out) {
    link(std::move(op), out, [](Result<T> value, Completion<T> to) { to.complete(std::move(value)); });
}

inline std::string textOf(const Bytes& bytes) {
    const auto view = bytes.view();
    return {reinterpret_cast<const char*>(view.data()), view.size()};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
}

inline Result<Json> parsed(const std::string& text, std::string_view what) {
    Json json = Json::parse(text, nullptr, false);
    if (json.is_discarded()) return Error{Errc::Corrupt, "the " + std::string(what) + " reply is not JSON", {}};
    return json;
}

inline std::string stringOf(const Json& object, const char* key) {
    if (!object.is_object()) return {};
    const auto found = object.find(key);
    return found != object.end() && found->is_string() ? found->get<std::string>() : std::string();
}

}  // namespace nodetool::files::detail
