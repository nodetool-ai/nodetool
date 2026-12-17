// Backwards-compatible HttpTransport in the qt namespace, backed by
// nodetool::account::NetHttpTransport (`nodetool_net`).
#pragma once

#include "nodetool/account/http_transport.h"
#include "nodetool/account/net_http_transport.h"

#include <memory>
#include <mutex>

namespace nodetool::account::qt {

// Thread affinity: thread-safe. `mutex_` guards `transport_`; `send()` captures
// a local `std::shared_ptr<NetHttpTransport>` under `mutex_` and holds it for
// the full duration of the request so concurrent copy or move assignment never
// destroys an in-flight transport. `send()` blocks on the calling worker
// thread, never the UI thread.
//
// Redirects are never followed: a redirect would carry the credential to
// another URL. A redirect status is returned to the caller as it is.
//
// The request's timeout is a deadline on the whole request, measured on a
// monotonic clock. The request's cancel flag aborts it in flight. Either
// answers status 0, as does a body cut short after the headers, so status 0
// always means no complete response. A request with a required origin is
// not sent to any other origin.
class QtHttpTransport final : public HttpTransport {
public:
  QtHttpTransport();
  ~QtHttpTransport() override = default;
  // Each copy lazily initializes its own NetHttpTransport.
  QtHttpTransport(const QtHttpTransport&);
  QtHttpTransport& operator=(const QtHttpTransport&);
  QtHttpTransport(QtHttpTransport&& other);
  QtHttpTransport& operator=(QtHttpTransport&& other);

  HttpResponse send(const HttpRequest& request) override;

private:
  mutable std::mutex mutex_;
  // Shared between `*this` and in-flight `send()` calls (unique ownership is
  // impossible because concurrent assignment must not destroy a live transport
  // while another thread is inside `send()`). Guarded by `mutex_`.
  std::shared_ptr<NetHttpTransport> transport_;
};

} // namespace nodetool::account::qt
