#include "nodetool/account/qt/QtHttpTransport.h"

#include <utility>

namespace nodetool::account::qt {

QtHttpTransport::QtHttpTransport() : transport_(std::make_shared<NetHttpTransport>()) {}

QtHttpTransport::QtHttpTransport(const QtHttpTransport&) : transport_(std::make_shared<NetHttpTransport>()) {}

QtHttpTransport& QtHttpTransport::operator=(const QtHttpTransport& other) {
  if (this == &other) {
    return *this;
  }
  std::lock_guard lock(mutex_);
  if (!transport_) {
    // Lazily restore a fresh NetHttpTransport if `*this` was previously moved-from;
    // preserve an already-initialized destination so concurrent `send()` keeps its client.
    transport_ = std::make_shared<NetHttpTransport>();
  }
  return *this;
}

QtHttpTransport::QtHttpTransport(QtHttpTransport&& other) {
  std::lock_guard lock(other.mutex_);
  transport_ = std::move(other.transport_);
}

QtHttpTransport& QtHttpTransport::operator=(QtHttpTransport&& other) {
  if (this == &other) {
    return *this;
  }
  std::shared_ptr<NetHttpTransport> displaced;
  {
    std::scoped_lock lock(mutex_, other.mutex_);
    displaced = std::move(transport_);
    transport_ = std::move(other.transport_);
  }
  // Destroy any displaced transport outside the locks so client shutdown never runs under mutex_.
  displaced.reset();
  return *this;
}

HttpResponse QtHttpTransport::send(const HttpRequest& request) {
  std::shared_ptr<NetHttpTransport> transport;
  {
    std::lock_guard lock(mutex_);
    transport = transport_;
  }
  if (!transport) {
    return {};
  }
  return transport->send(request);
}

} // namespace nodetool::account::qt
