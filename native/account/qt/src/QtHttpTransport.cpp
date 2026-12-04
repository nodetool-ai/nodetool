#include "nodetool/account/qt/QtHttpTransport.h"

namespace nodetool::account::qt {

HttpResponse QtHttpTransport::send(const HttpRequest& request) {
  return transport_.send(request);
}

} // namespace nodetool::account::qt
