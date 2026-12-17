// Qt-free HttpTransport backed by nodetool_net (`nodetool::net::Client`).
#pragma once

#include "nodetool/account/http_transport.h"

#include <memory>

namespace nodetool::account {

// Thread affinity: thread-safe. Lazily creates and uniquely owns one
// `nodetool::net::Client` (synchronized with a mutex; failed startup leaves it
// uninitialized so a later send() can retry) and shuts it down cleanly on
// destruction. send() blocks on the calling worker thread, never on a UI thread.
//
// Redirects are never followed: a redirect would carry a credential to
// another URL. A 3xx response is returned to the caller as-is.
//
// The request's timeout is a wall-clock deadline on the whole request. The
// request's cancel flag aborts it in flight via std::stop_token. Either
// answers status 0, as does a connection failure or a body cut short after
// the headers, so status 0 always means no complete response. A request with
// a required origin is not sent to any other origin.
class NetHttpTransport final : public HttpTransport {
public:
  NetHttpTransport();
  ~NetHttpTransport() override;
  NetHttpTransport(const NetHttpTransport&) = delete;
  NetHttpTransport& operator=(const NetHttpTransport&) = delete;
  NetHttpTransport(NetHttpTransport&&) noexcept;
  NetHttpTransport& operator=(NetHttpTransport&&) noexcept;

  HttpResponse send(const HttpRequest& request) override;

private:
  struct Impl;
  std::unique_ptr<Impl> impl_;
};

} // namespace nodetool::account
