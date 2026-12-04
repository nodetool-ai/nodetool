// Backwards-compatible HttpTransport in the qt namespace, backed by
// nodetool::account::NetHttpTransport (`nodetool_net`).
#pragma once

#include "nodetool/account/http_transport.h"
#include "nodetool/account/net_http_transport.h"

namespace nodetool::account::qt {

// Thread affinity: thread-safe, delegating to NetHttpTransport.
// send() blocks on the calling worker thread, never the UI thread.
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
  QtHttpTransport() = default;
  ~QtHttpTransport() override = default;
  // Each copy lazily initializes its own NetHttpTransport.
  QtHttpTransport(const QtHttpTransport&);
  QtHttpTransport& operator=(const QtHttpTransport&);
  QtHttpTransport(QtHttpTransport&&) noexcept = default;
  QtHttpTransport& operator=(QtHttpTransport&&) noexcept = default;

  HttpResponse send(const HttpRequest& request) override;

private:
  NetHttpTransport transport_;
};

} // namespace nodetool::account::qt
