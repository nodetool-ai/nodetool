#include "nodetool/mcp/server.h"

#include <algorithm>
#include <exception>
#include <map>
#include <utility>

#if defined(__APPLE__)
#include <malloc/malloc.h>
#elif defined(__GLIBC__)
#include <malloc.h>
#endif

namespace nodetool::mcp {

namespace {

constexpr std::size_t kReclaimHeapThreshold = std::size_t{1} << 20U;

void reclaimLargeHeap() noexcept {
#if defined(__APPLE__)
    (void)::malloc_zone_pressure_relief(nullptr, 0);
#elif defined(__GLIBC__)
    (void)::malloc_trim(0);
#endif
}

Json response(const Json& id, Json result) { return Json{{"jsonrpc", "2.0"}, {"id", id}, {"result", std::move(result)}}; }

Json failure(const Json& id, const RpcError& error) {
    return Json{{"jsonrpc", "2.0"}, {"id", id}, {"error", {{"code", error.code}, {"message", error.message}}}};
}

// A request id is a string or an integer. JSON-RPC allows a fraction, which no MCP client sends.
bool validId(const Json& id) { return id.is_string() || id.is_number_integer(); }

}  // namespace

std::string dumpJson(const Json& value) { return value.dump(-1, ' ', false, Json::error_handler_t::replace); }

// Session's thread only.
struct Session::State {
    ServerInfo info;
    ToolProvider* provider = nullptr;    // borrowed, outlives the session
    Transport* transport = nullptr;      // borrowed, outlives the session
    bool open = true;
    bool initialized = false;
    std::string protocol;
    // The text of each request id that waits for the provider -> whether the client cancelled it.
    std::map<std::string, bool> pending;

    void send(const Json& message) const {
        if (open) transport->send(dumpJson(message));
    }
};

Session::Session(ServerInfo info, ToolProvider& provider, Transport& transport) : m_state(std::make_shared<State>()) {
    m_state->info = std::move(info);
    m_state->provider = &provider;
    m_state->transport = &transport;
}

Session::~Session() { close(); }

void Session::close() { m_state->open = false; }

bool Session::initialized() const { return m_state->initialized; }

std::string Session::protocolVersion() const { return m_state->protocol; }

std::size_t Session::pending() const { return m_state->pending.size(); }

void Session::notifyToolsChanged() {
    const State& state = *m_state;
    if (!state.info.toolsListChanged || !state.initialized) return;
    state.send(Json{{"jsonrpc", "2.0"}, {"method", "notifications/tools/list_changed"}});
}

void Session::rejectOversized() {
    const State& state = *m_state;
    if (!state.open) return;
    state.send(failure(nullptr, {rpc::kInvalidRequest, "The message exceeds the maximum allowed size."}));
}

void Session::receive(std::string_view text) {
    State& state = *m_state;
    if (!state.open) return;
    Json message = Json::parse(text, nullptr, false);
    if (message.is_discarded()) {
        state.send(failure(nullptr, {rpc::kParseError, "The message is not JSON."}));
        return;
    }
    if (message.is_array()) {
        state.send(failure(nullptr, {rpc::kInvalidRequest, "Batches are not supported."}));
        return;
    }
    if (!message.is_object()) {
        state.send(failure(nullptr, {rpc::kInvalidRequest, "A message is a JSON object."}));
        return;
    }
    const auto idIt = message.find("id");
    const bool request = idIt != message.end();
    const Json id = request ? *idIt : Json();
    const auto methodIt = message.find("method");
    // A response to a request of this server. It sends none, so there is nothing to match.
    if (methodIt == message.end()) return;
    const auto versionIt = message.find("jsonrpc");
    if (versionIt == message.end() || *versionIt != "2.0" || !methodIt->is_string() || (request && !validId(id))) {
        if (request) state.send(failure(validId(id) ? id : Json(), {rpc::kInvalidRequest, "Not a JSON-RPC 2.0 request."}));
        return;
    }
    const std::string method = std::move(methodIt->get_ref<std::string&>());
    const auto paramsIt = message.find("params");
    Json params = paramsIt == message.end() ? Json::object() : std::move(*paramsIt);
    message = Json();
    if (!request) {
        if (method == "notifications/initialized") {
            state.initialized = true;
        } else if (method == "notifications/cancelled" && params.is_object()) {
            if (const auto cancelled = params.find("requestId"); cancelled != params.end()) {
                if (const auto it = state.pending.find(cancelled->dump()); it != state.pending.end()) it->second = true;
            }
        }
        return;
    }
    if (!params.is_object()) {
        state.send(failure(id, {rpc::kInvalidParams, "params must be an object."}));
        return;
    }
    if (method == "initialize") {
        const auto requested = params.find("protocolVersion");
        std::string version(kProtocolVersions.front());
        if (requested != params.end() && requested->is_string() &&
            std::ranges::find(kProtocolVersions, requested->get<std::string>()) != kProtocolVersions.end()) {
            version = requested->get<std::string>();
        }
        state.protocol = version;
        Json capabilities{{"tools", {{"listChanged", state.info.toolsListChanged}}}};
        if (!state.provider->resources().empty()) capabilities["resources"] = Json{{"listChanged", false}};
        Json result{{"protocolVersion", version},
                    {"capabilities", std::move(capabilities)},
                    {"serverInfo", {{"name", state.info.name}, {"version", state.info.version}}}};
        if (!state.info.instructions.empty()) result["instructions"] = state.info.instructions;
        state.send(response(id, std::move(result)));
        return;
    }
    if (method == "ping") {
        state.send(response(id, Json::object()));
        return;
    }
    if (method == "resources/list") {
        state.send(response(id, Json{{"resources", state.provider->resources()}}));
        return;
    }
    if (method == "resources/read") {
        const auto uri = params.find("uri");
        Json contents = uri != params.end() && uri->is_string() ? state.provider->readResource(uri->get<std::string>()) : Json();
        if (contents.is_null()) {
            state.send(failure(id, {rpc::kResourceNotFound, "Unknown resource."}));
        } else {
            state.send(response(id, Json{{"contents", std::move(contents)}}));
        }
        return;
    }
    const bool list = method == "tools/list";
    if (!list && method != "tools/call") {
        state.send(failure(id, {rpc::kMethodNotFound, "Unknown method: " + method}));
        return;
    }
    std::string name;
    Json arguments = Json::object();
    if (!list) {
        const auto nameIt = params.find("name");
        if (nameIt == params.end() || !nameIt->is_string() || nameIt->get<std::string>().empty()) {
            state.send(failure(id, {rpc::kInvalidParams, "tools/call needs a tool name."}));
            return;
        }
        name = std::move(nameIt->get_ref<std::string&>());
        if (const auto argsIt = params.find("arguments"); argsIt != params.end() && !argsIt->is_null()) {
            if (!argsIt->is_object()) {
                state.send(failure(id, {rpc::kInvalidParams, "arguments must be an object."}));
                return;
            }
            arguments = std::move(*argsIt);
        }
        params = Json();
    }
    const std::string key = id.dump();
    if (state.pending.contains(key)) {
        state.send(failure(id, {rpc::kInvalidRequest, "A request with this id is still running."}));
        return;
    }
    if (state.pending.size() >= kMaxPending) {
        state.send(failure(id, {rpc::kServerBusy, "Too many requests are running. Wait for an answer, then retry."}));
        return;
    }
    // Before the provider runs, so that an answer it gives at once finds the request.
    state.pending.emplace(key, false);
    const std::weak_ptr<State> weak = m_state;
    // NOLINTNEXTLINE(bugprone-exception-escape): the closure's implicit move moves a Json and a string, which do not throw
    auto answer = [weak, id, key, list](std::variant<Json, RpcError> outcome) {
        if (!settle(weak, key)) return;
        const auto self = weak.lock();
        if (const auto* error = std::get_if<RpcError>(&outcome)) {
            self->send(failure(id, *error));
            return;
        }
        Json value = std::get<Json>(std::move(outcome));
        if (list) {
            if (!value.is_array()) {
                self->send(failure(id, {rpc::kInternalError, "The tool list is not an array."}));
                return;
            }
            self->send(response(id, Json{{"tools", std::move(value)}}));
        } else if (!value.is_object()) {
            self->send(failure(id, {rpc::kInternalError, "The tool result is not an object."}));
        } else {
            self->send(response(id, std::move(value)));
        }
    };
    try {
        if (list) {
            state.provider->listTools(std::move(answer));
        } else {
            state.provider->callTool(name, std::move(arguments), std::move(answer));
        }
    } catch (const std::exception& error) {
        // The provider failed before it answered: the request ends here.
        if (settle(weak, key)) state.send(failure(id, {rpc::kInternalError, error.what()}));
    }
}

bool Session::settle(const std::weak_ptr<State>& weak, const std::string& key) {
    const auto state = weak.lock();
    if (!state) return false;
    const auto it = state->pending.find(key);
    if (it == state->pending.end()) return false;
    const bool cancelled = it->second;
    state->pending.erase(it);
    return state->open && !cancelled;
}

void LineReader::releaseExcess() {
    const std::size_t cap = m_buffer.capacity();
    if (cap > kRetainCapacity) {
        std::string().swap(m_buffer);
        if (cap >= kReclaimHeapThreshold) reclaimLargeHeap();
    } else {
        m_buffer.clear();
    }
}

std::vector<LineEvent> LineReader::feedEvents(std::string_view bytes) {
    std::vector<LineEvent> events;
    while (!bytes.empty()) {
        const auto newline = bytes.find('\n');
        const std::string_view part = bytes.substr(0, newline);
        if (!m_skipping) {
            if (m_buffer.size() + part.size() > m_max) {
                releaseExcess();
                m_skipping = true;
                ++m_dropped;
            } else {
                m_buffer.append(part);
            }
        }
        if (newline == std::string_view::npos) break;
        bytes.remove_prefix(newline + 1);
        if (m_skipping) {
            events.push_back(LineEvent{{}, true});
            releaseExcess();
        } else {
            if (!m_buffer.empty() && m_buffer.back() == '\r') m_buffer.pop_back();
            if (!m_buffer.empty()) {
                events.push_back(LineEvent{std::move(m_buffer), false});
                m_buffer = std::string();
            } else {
                releaseExcess();
            }
        }
        m_skipping = false;
    }
    return events;
}

std::vector<std::string> LineReader::feed(std::string_view bytes) {
    std::vector<std::string> lines;
    for (auto& event : feedEvents(bytes)) {
        if (!event.oversized) lines.push_back(std::move(event.line));
    }
    return lines;
}

}  // namespace nodetool::mcp
