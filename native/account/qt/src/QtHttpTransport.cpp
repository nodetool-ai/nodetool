#include "nodetool/account/qt/QtHttpTransport.h"

namespace nodetool::account::qt {

QtHttpTransport::QtHttpTransport(const QtHttpTransport&) {}

QtHttpTransport& QtHttpTransport::operator=(const QtHttpTransport& other) {
  if (this == &other) {
    return *this;
  }
  // Restore a fresh lazily initialized NetHttpTransport even if `*this` was
  // previously moved-from (leaving its underlying impl_ null).
  transport_ = NetHttpTransport{};
  return *this;
}

HttpResponse QtHttpTransport::send(const HttpRequest& request) {
  return transport_.send(request);
}

} // namespace nodetool::account::qt
