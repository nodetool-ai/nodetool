#pragma once

#include <nlohmann/json.hpp>

#include <array>
#include <cstddef>
#include <functional>
#include <memory>
#include <string>
#include <string_view>
#include <variant>
#include <vector>

// The core of a Model Context Protocol server: JSON-RPC 2.0 with initialize,
// ping, tools/list, tools/call, resources/list and resources/read. Qt-free. A ToolProvider supplies the tools
// and runs each call. A Transport carries the answers of one connection, and
// the connection's owner feeds each received message to Session::receive.
namespace nodetool::mcp {

using Json = nlohmann::json;

// The protocol revisions a session answers with. The first is the newest.
inline constexpr std::array<std::string_view, 3> kProtocolVersions{"2025-06-18", "2025-03-26", "2024-11-05"};

// The largest message a LineReader passes on.
inline constexpr std::size_t kMaxMessageBytes = std::size_t{32} * 1024 * 1024;

// JSON-RPC 2.0 error codes, and the server-defined code of a full session.
namespace rpc {
inline constexpr int kParseError = -32700;
inline constexpr int kInvalidRequest = -32600;
inline constexpr int kMethodNotFound = -32601;
inline constexpr int kInvalidParams = -32602;
inline constexpr int kInternalError = -32603;
inline constexpr int kServerBusy = -32000;
inline constexpr int kResourceNotFound = -32002;
}  // namespace rpc

// A protocol error that answers a request in place of a result. Value.
struct RpcError {
    int code = rpc::kInternalError;
    std::string message;
};

// What initialize reports. Value.
struct ServerInfo {
    std::string name;
    std::string version;
    // For the client's model: what the tools act on and how to start. Empty: none.
    std::string instructions;
    // True when the server tells its client that tools/list changed:
    // initialize offers tools.listChanged, and Session::notifyToolsChanged
    // sends notifications/tools/list_changed.
    bool toolsListChanged = false;
};

// The tools of a server. Thread affinity is the session's: the session calls
// it on the session's thread, and the provider calls each `done` exactly once
// on that thread, before it returns or later.
class ToolProvider {
public:
    // A JSON array of MCP tool objects (name, description, inputSchema, annotations).
    using ToolsDone = std::function<void(std::variant<Json, RpcError>)>;
    // A CallToolResult object (content, isError), or a protocol error such as an unknown tool.
    using CallDone = std::function<void(std::variant<Json, RpcError>)>;
    virtual ~ToolProvider() = default;
    virtual void listTools(ToolsDone done) = 0;
    // `arguments` is an object.
    virtual void callTool(const std::string& name, Json arguments, CallDone done) = 0;
    // The MCP resource objects (uri, name, mimeType). Empty: the session offers no resources.
    virtual Json resources() const { return Json::array(); }
    // The contents array of one resource, or null when the uri names none.
    virtual Json readResource(const std::string& uri) const {
        (void)uri;
        return nullptr;
    }
};

// The sending half of one connection. Called on the session's thread.
class Transport {
public:
    virtual ~Transport() = default;
    // One complete JSON-RPC message, without a line end.
    virtual void send(std::string message) = 0;
};

// The server side of one connection.
//
// Single thread: construct it, call it, and let the provider answer on one
// thread. It borrows the provider and the transport, which must outlive it.
// A provider answer that arrives after close() or after the destructor sends
// nothing: each pending answer holds a weak reference to the session's state.
class Session {
public:
    Session(ServerInfo info, ToolProvider& provider, Transport& transport);
    ~Session();
    Session(const Session&) = delete;
    Session& operator=(const Session&) = delete;
    Session(Session&&) = delete;
    Session& operator=(Session&&) = delete;

    // Handles one JSON-RPC message as text. Requests get one answer through
    // the transport, now or when the provider answers. Notifications and
    // responses get none.
    void receive(std::string_view message);
    // Answers an over-long frame dropped by LineReader with JSON-RPC Invalid Request.
    void rejectOversized();
    // True after the client sent notifications/initialized.
    bool initialized() const;
    // The protocol revision initialize agreed on. Empty before initialize.
    std::string protocolVersion() const;
    // The requests that have no answer yet.
    std::size_t pending() const;
    // Sends notifications/tools/list_changed, so the client lists the tools
    // again. Only when ServerInfo::toolsListChanged is true and the client
    // sent notifications/initialized. Nothing after close().
    void notifyToolsChanged();
    // Stops every later answer.
    void close();

    // The most requests that wait for the provider at one time.
    static constexpr std::size_t kMaxPending = 64;

private:
    struct State;
    // Ends the wait of one request. False when the session is gone or closed,
    // or the client cancelled the request.
    static bool settle(const std::weak_ptr<State>& weak, const std::string& key);
    // Shared with nothing that owns it: pending provider answers hold weak
    // references, so an answer that outlives the session finds it gone.
    std::shared_ptr<State> m_state;
};

// One item produced by LineReader::feedEvents(). Either a complete line
// (oversized == false) or a marker for a line dropped past the size limit.
// Value.
struct LineEvent {
    std::string line;
    bool oversized = false;
};

// Splits a byte stream into newline-delimited messages. A trailing carriage
// return is removed and an empty line is skipped. A line longer than the limit
// is dropped whole and counted. One owning thread.
class LineReader {
public:
    // Capacity above this limit is released back to the allocator after each line.
    static constexpr std::size_t kRetainCapacity = 65536;

    explicit LineReader(std::size_t maxLine = kMaxMessageBytes) : m_max(maxLine) {}
    // The complete lines in the bytes read so far, oldest first.
    std::vector<std::string> feed(std::string_view bytes);
    // Complete lines and oversized-line markers in stream order.
    std::vector<LineEvent> feedEvents(std::string_view bytes);
    // How many lines were too long.
    std::size_t dropped() const { return m_dropped; }
    // The bytes of the line that has no line end yet.
    std::size_t buffered() const { return m_buffer.size(); }
    // Current buffer capacity (for diagnostics and tests).
    std::size_t capacity() const { return m_buffer.capacity(); }

private:
    void releaseExcess();

    std::string m_buffer;
    std::size_t m_max;
    std::size_t m_dropped = 0;
    bool m_skipping = false;
};

// A JSON value as compact text. Invalid UTF-8 becomes U+FFFD instead of an exception.
std::string dumpJson(const Json& value);

}  // namespace nodetool::mcp
