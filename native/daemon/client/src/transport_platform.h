#pragma once

#include "nodetool/daemon/transport.h"

// What transport_common.cpp needs from the platform file.
namespace nodetool::daemon::transport::detail {

// Fills `socketDir` and `socket` from the folder identity of `endpoint` (4.1).
Result<void> fillEndpointAddress(Endpoint& endpoint);

} // namespace nodetool::daemon::transport::detail
