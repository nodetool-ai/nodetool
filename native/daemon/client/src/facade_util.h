#pragma once

#include "nodetool/daemon/client.h"

#include <nodetool/documents/documents.h>

#include <atomic>
#include <cstring>
#include <functional>
#include <string>
#include <utility>

// Helpers shared by the service backends. Stateless.
namespace nodetool::daemon::detail {

// Thread-safe RAII guard for lambdas posted to a `Lane`.
// Held via shared_ptr by the posted lambda (and briefly by the caller across
// `work->post`). If `work->post` fails, the caller disarms the guard and
// completes with the exact post error. If an accepted job is discarded without
// running (e.g. `Lane::shutdown` or `Lane::stop`), destroying the lambda drops
// the last reference outside the lane mutex, running `onAbandon` (such as
// discarding a stage handle) and completing `completion` with `Cancelled`.
template<class T>
class QueuedWorkGuard {
public:
    explicit QueuedWorkGuard(Completion<T> completion, std::function<void()> onAbandon = {})
        : m_completion(std::move(completion)), m_onAbandon(std::move(onAbandon)) {}
    QueuedWorkGuard(const QueuedWorkGuard&) = delete;
    QueuedWorkGuard& operator=(const QueuedWorkGuard&) = delete;
    QueuedWorkGuard(QueuedWorkGuard&&) = delete;
    QueuedWorkGuard& operator=(QueuedWorkGuard&&) = delete;

    void disarm() noexcept { m_armed.store(false, std::memory_order_release); }

    ~QueuedWorkGuard() noexcept {
        if (!m_armed.exchange(false, std::memory_order_acq_rel)) return;
        try {
            if (m_onAbandon) m_onAbandon();
        } catch (...) { // NOLINT(bugprone-empty-catch): noexcept destructor
        }
        try {
            m_completion.complete(nodetool::detail::cancelled());
        } catch (...) { // NOLINT(bugprone-empty-catch): noexcept destructor
        }
    }

private:
    Completion<T> m_completion;
    std::function<void()> m_onAbandon;
    std::atomic<bool> m_armed{true};
};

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
