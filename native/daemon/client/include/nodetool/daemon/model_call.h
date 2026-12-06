#pragma once

#include "nodetool/daemon/client.h"

#include <functional>
#include <memory>
#include <string>

// The model service of a graph run over the daemon (daemon.md section 10). The
// graph runner's HostOptions::modelCall takes the function this header makes,
// so a run reads and writes through the app's connection and its grants.
namespace nodetool::daemon {

// One model call. `done` runs once, on the client's IO thread or on the
// calling thread when the client is gone.
//   ok:   `body` is {"result": <the response's result>, "payload": <the
//         response payload as JSON, or null when it is empty or not JSON>}.
//   !ok:  `body` is {"code": <wire error code of 4.5>, "message": <text>,
//         "subject": <text>}.
// The types are standard library types only, so the graph runner declares the
// same signature without this library.
using ModelCallDone = std::function<void(bool ok, std::string body)>;
using ModelCall = std::function<void(std::string method, std::string paramsJson, std::string payload, ModelCallDone done)>;

// `paramsJson` is the request params, an object. `payload` is the request
// payload, empty for none. The function holds `client` weakly: after the
// client is gone every call ends with the code "cancelled". The Op of each
// call is detached, so dropping the function does not cancel a call in flight.
ModelCall modelCall(const std::shared_ptr<Client>& client);

} // namespace nodetool::daemon
