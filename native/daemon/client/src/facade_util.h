#pragma once

#include "nodetool/daemon/client.h"

#include <nodetool/documents/documents.h>

#include <cstring>
#include <string>
#include <utility>

// Helpers shared by the service backends. Stateless.
namespace nodetool::daemon::detail {

template<class T> Op<T> failedOp(Error error) {
    Completion<T> completion;
    auto op = completion.operation();
    completion.complete(std::move(error));
    return op;
}

// Maps the reply of `op` with `map(Reply) -> Result<T>` on the completing
// thread, the client's IO thread. A stop of the returned Op cancels `op`.
template<class T, class F> Op<T> mapReply(Op<Reply> op, F map) {
    Completion<T> out;
    auto result = out.operation();
    documents::detail::link(std::move(op), out, [map = std::move(map)](Result<Reply> reply, const Completion<T>& done) {
        if (!reply) done.complete(reply.error());
        else done.complete(map(std::move(reply).value()));
    });
    return result;
}

inline Bytes bytesOf(std::string_view text) {
    std::vector<std::byte> out(text.size());
    if (!text.empty()) std::memcpy(out.data(), text.data(), text.size());
    return Bytes(std::move(out));
}

inline std::string textOf(const Bytes& bytes) {
    const auto view = bytes.view();
    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
    return {reinterpret_cast<const char*>(view.data()), view.size()};
}

} // namespace nodetool::daemon::detail
