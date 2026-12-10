#pragma once

// Where a call to Node logic goes (decision D7 of the sidecar round): the
// server of a Remote host, or the provider sidecar of a local data folder,
// which serves the same tRPC names and shapes (docs/plans/native-apps/
// sidecar.md, rule R5). The host picks the resolver at open and owns it. A
// typed group client, such as Providers in services.h, sends its procedures
// through it and never branches on the host mode.

#include <nodetool/core/result.h>

#include <cstdint>
#include <functional>
#include <memory>
#include <optional>
#include <string>

namespace nodetool::session {
class ServerSession;
}

namespace nodetool::app {

// Immutable value. Never write `token` to a log line.
struct Endpoint {
    std::string baseUrl;  // "http://127.0.0.1:<port>" for the sidecar, else the server's base URL
    std::string token;    // the bearer token, empty for none
};

enum class EndpointKind : std::uint8_t { Server, Sidecar, None };

// One message to the MCP endpoint of the host: POST <base>/mcp, the
// Streamable HTTP transport of MCP. Value.
struct McpRequest {
    std::string body;             // one JSON-RPC message
    std::string sessionId;        // Mcp-Session-Id of a stateful endpoint, empty for none
    std::string protocolVersion;  // MCP-Protocol-Version after initialize, empty before
};

// The HTTP answer to one McpRequest. Immutable value.
struct McpAnswer {
    int status = 0;
    std::string contentType;  // "application/json" or "text/event-stream"; empty: not said
    std::string sessionId;    // the Mcp-Session-Id header, empty for none
    std::string body;
};

// Resolves the endpoint again for each call, so a restarted sidecar, with a
// new port and token, is found without a host switch.
//
// Thread affinity: UI thread only (the thread that runs the Qt event loop).
// No method blocks. Results arrive from the event loop or on a network
// thread, as each method states.
class EndpointResolver {
public:
    virtual ~EndpointResolver() = default;
    virtual EndpointKind kind() const noexcept = 0;
    // The endpoint when a call needs no process start, else nullopt.
    virtual std::optional<Endpoint> ready() const = 0;
    // Finds the endpoint of one call and starts the sidecar when it does not
    // run. `done` runs once, from the event loop, never inside this call.
    // A start that fails gives Errc::SidecarFailed with the log path in
    // Error::subject.
    virtual void resolve(std::function<void(Result<Endpoint>)> done) = 0;
    // Sends one tRPC procedure and completes with `result.data` as JSON text.
    // A call that fails with Unauthorized or Offline (a refused connection)
    // resolves the endpoint again and is sent once more. The Op completes on
    // a network thread: deliver it with Op::then(receiver). A dropped Op or
    // Task cancels the request.
    virtual Op<std::string> trpc(std::string procedure, std::string inputJson, bool mutation) = 0;
    // Sends one MCP message with the bearer token and completes with the
    // HTTP answer, whatever its status, except 401: a refused token resolves
    // the endpoint again and the message is sent once more, then the call
    // fails with Unauthorized. No other failure sends it again, because a
    // tools/call can have started a paid generation before the connection
    // broke. Offline when nothing answers. A tools/call answers when its tool
    // is done, so a call can run for minutes. The Op completes on a network
    // thread: deliver it with Op::then(receiver). A dropped Op or Task
    // cancels the request.
    virtual Op<McpAnswer> mcp(McpRequest request) = 0;
};

// The server of `session`. Ready at once.
std::shared_ptr<EndpointResolver> serverResolver(std::shared_ptr<session::ServerSession> session);

// The provider sidecar of the absolute data folder `dataDir`, whose daemon
// serves the local project. The process starter is in sidecar.h. Opening the
// host starts no process (sidecar.md, rule R3): the first call does.
std::shared_ptr<EndpointResolver> sidecarResolver(std::string dataDir);

// No endpoint: every call fails with `error`, for example a local host whose
// database this process opened itself, which the sidecar cannot share.
std::shared_ptr<EndpointResolver> noResolver(Error error);

}  // namespace nodetool::app
