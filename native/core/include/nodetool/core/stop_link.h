#pragma once

#include <stop_token>
#include <utility>

namespace nodetool {

// Copyable stop-callback functor. request_stop() runs on a stack copy: a downstream callback can
// synchronously destroy the owning StopLink, and with it this functor and the last other
// reference to the stop state.
struct ForwardStop {
    std::stop_source target;
    void operator()() const noexcept {
        auto keepAlive = target;
        keepAlive.request_stop();
    }
};

// Thread-safe. Links up to four external stop tokens into one stop_source. An empty token links
// nothing. source is declared first so the stop_callbacks deregister before source is destroyed.
//
// Destruction: ~StopLink deregisters each stop_callback. When another thread is running a
// forwarded stop at that moment, the destructor blocks until that callback returns, and that
// callback runs every stop_callback registered on source. Destroy a StopLink outside any lock
// that such a downstream callback can take, or the two threads deadlock. Destroying it from
// inside the forwarded stop on the same thread does not block.
struct StopLink {
    StopLink(std::stop_token a, std::stop_token b, std::stop_token c = {}, std::stop_token d = {})
        : first(std::move(a), ForwardStop{source}),
          second(std::move(b), ForwardStop{source}),
          third(std::move(c), ForwardStop{source}),
          fourth(std::move(d), ForwardStop{source}) {}
    ~StopLink() = default;
    StopLink(const StopLink&) = delete;
    StopLink& operator=(const StopLink&) = delete;

    std::stop_source source;
    std::stop_callback<ForwardStop> first;
    std::stop_callback<ForwardStop> second;
    std::stop_callback<ForwardStop> third;
    std::stop_callback<ForwardStop> fourth;
};

} // namespace nodetool
