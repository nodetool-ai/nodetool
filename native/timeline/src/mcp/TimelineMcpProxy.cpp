#include "mcp/TimelineMcpProxy.h"

#include <nodetool/app_host/services.h>
#include <nodetool/mcp/commands.h>
#include <nodetool/qt/receiver.h>

#include <QCoreApplication>
#include <QDebug>
#include <QPointer>
#include <QString>
#include <QTimer>

#include <algorithm>
#include <array>
#include <cstdint>
#include <map>
#include <optional>
#include <utility>
#include <variant>
#include <vector>

namespace nt::mcp {

namespace {

namespace app = nodetool::app;
namespace core = nodetool::mcp;
using nodetool::mcp::Json;

constexpr std::array<std::string_view, 5> kForwarded{"find_model", "list_providers", "list_models", "generate_text", "transcribe_audio"};
// The arguments that the relay and the app route a call by. The endpoint does not take them.
constexpr std::array<const char*, 2> kRouting{"project", "timeline_id"};
constexpr const char* kProtocolVersion = "2025-06-18";
constexpr int kMaxListPages = 20;
constexpr std::size_t kMaxQuotedBody = 300;
constexpr const char* kNoProject = "No project is open in NodeTool Timeline. Open one, then retry.";
constexpr const char* kProjectChanged = "The open project changed. Retry.";

std::string errorText(const nodetool::Error& error) {
    std::string text = error.message;
    if (error.code == nodetool::Errc::SidecarFailed && !error.subject.empty()) text += " The sidecar log is at " + error.subject + ".";
    return text;
}

// The error member of a JSON-RPC response, or nullopt.
std::optional<core::RpcError> rpcErrorOf(const Json& message) {
    const auto error = message.find("error");
    if (error == message.end()) return std::nullopt;
    core::RpcError out;
    if (error->is_object()) {
        if (const auto code = error->find("code"); code != error->end() && code->is_number_integer()) out.code = code->get<int>();
        if (const auto text = error->find("message"); text != error->end() && text->is_string()) out.message = text->get<std::string>();
    }
    if (out.message.empty()) out.message = "The endpoint answered an error without a message.";
    return out;
}

// The JSON-RPC response to request `id` in an answer: its JSON body, or a
// `data:` line of an event stream. Text: why there is none.
std::variant<Json, std::string> responseOf(const app::McpAnswer& answer, std::uint64_t id) {
    std::vector<std::string> messages;
    if (answer.contentType.starts_with("text/event-stream")) {
        std::size_t start = 0;
        while (start < answer.body.size()) {
            std::size_t end = answer.body.find('\n', start);
            if (end == std::string::npos) end = answer.body.size();
            std::string_view line(answer.body.data() + start, end - start);
            if (line.ends_with('\r')) line.remove_suffix(1);
            if (line.starts_with("data:")) messages.emplace_back(line.substr(5));
            start = end + 1;
        }
    } else {
        messages.push_back(answer.body);
    }
    for (const auto& text : messages) {
        Json message = Json::parse(text, nullptr, false);
        if (message.is_object() && message.contains("id") && message["id"] == Json(id)) return message;
    }
    if (answer.status < 200 || answer.status >= 300) {
        std::string why = "the endpoint answered HTTP " + std::to_string(answer.status);
        const Json body = Json::parse(answer.body, nullptr, false);
        if (const auto error = body.is_object() ? rpcErrorOf(body) : std::nullopt) return why + ": " + error->message;
        if (!answer.body.empty()) why += ": " + answer.body.substr(0, kMaxQuotedBody);
        return why;
    }
    return std::string("the endpoint's answer holds no response to the request");
}

std::string dump(const Json& message) { return message.dump(-1, ' ', false, Json::error_handler_t::replace); }

std::optional<std::string_view> stringField(const Json& object, const char* key) {
    if (!object.is_object()) return std::nullopt;
    const auto it = object.find(key);
    if (it == object.end() || !it->is_string()) return std::nullopt;
    return it->get_ref<const std::string&>();
}

}  // namespace

// The MCP session with the open project's endpoint, the tool list and the
// requests in flight. UI thread only. Owned by TimelineMcpProxy through
// m_state. Each answer finds the state through a QPointer to the owner, so an
// answer after the owner's destruction does nothing.
struct TimelineMcpProxy::State {
    // A JSON-RPC response object, or the reason there is none.
    using Response = std::variant<Json, std::string>;
    using Answered = std::function<void(State&, nodetool::Result<app::McpAnswer>)>;
    using Opened = std::function<void(State&, std::optional<std::string> error)>;
    using Responded = std::function<void(State&, Response)>;
    enum class Phase : std::uint8_t { Closed, Opening, Open };

    State(TimelineMcpProxy& proxy, ProvidersGetter getter)
        : owner(&proxy), providers(std::move(getter)), receiver(nodetool::qt::Receiver::create(&proxy)) {}
    // Silences every pending delivery before the rest goes.
    ~State() { tasks.clear(); }
    State(const State&) = delete;
    State& operator=(const State&) = delete;
    State(State&&) = delete;
    State& operator=(State&&) = delete;

    // The owner. Never null while the state lives.
    TimelineMcpProxy* owner;
    ProvidersGetter providers;
    // Op::then takes a shared_ptr and the operations hold it weakly, so this
    // is the one strong reference: deliveries stop when the state goes.
    std::shared_ptr<nodetool::qt::Receiver> receiver;

    // The session. Weak: the host owns the endpoint, and a session does not keep a closed host's group.
    std::weak_ptr<app::Providers> endpoint;
    std::uint64_t generation = 0;  // counts the sessions; an answer of an earlier one is stale
    Phase phase = Phase::Closed;
    std::string sessionId;
    std::string protocolVersion;
    std::vector<Opened> opening;  // the requests that wait for the session

    Json tools = Json::array();
    std::weak_ptr<app::Providers> listed;  // the endpoint whose list was read or asked for
    bool listing = false;
    bool listFailed = false;
    // The listNow callers that wait for the list in progress, by key.
    std::map<std::uint64_t, std::function<void()>> listWaiters;
    std::uint64_t nextWaiter = 0;

    // Destroyed first: each Task silences its delivery.
    std::map<std::uint64_t, nodetool::Task> tasks;
    std::uint64_t nextTask = 0;
    std::uint64_t nextId = 0;

    // Posts `message` in the current session. `done` runs on the UI thread with the answer, while the proxy lives.
    void post(app::Providers& to, const Json& message, Answered done) {
        const std::uint64_t key = ++nextTask;
        const QPointer<TimelineMcpProxy> self(owner);
        auto op = to.mcp(app::McpRequest{dump(message), sessionId, protocolVersion});
        // NOLINTNEXTLINE(clang-analyzer-cplusplus.NewDeleteLeaks): `tasks` owns the Task that holds the callback, until it runs or the proxy goes.
        tasks.emplace(key, std::move(op).then(receiver, [self, key, done = std::move(done)](nodetool::Result<app::McpAnswer> answer) {
            if (!self) return;
            State& state = *self->m_state;
            // The Task ends after done; done may add tasks of its own.
            const auto finished = state.tasks.extract(key);
            try {
                done(state, std::move(answer));
            } catch (const Json::exception& e) {
                qWarning().noquote() << "MCP: malformed JSON in provider response:" << e.what();
            }
        }));
    }

    void opened(std::optional<std::string> error) {
        if (error) {
            phase = Phase::Closed;
            sessionId.clear();
            protocolVersion.clear();
        }
        auto waiting = std::exchange(opening, {});
        for (auto& then : waiting) then(*this, error);
    }

    // Opens the MCP session with `to` once: initialize, then
    // notifications/initialized. A stateless endpoint gives no session id.
    void open(const std::shared_ptr<app::Providers>& to, Opened then) {
        if (endpoint.lock() != to) {
            endpoint = to;
            ++generation;
            phase = Phase::Closed;
            sessionId.clear();
            protocolVersion.clear();
            auto waiting = std::exchange(opening, {});
            for (auto& earlier : waiting) earlier(*this, std::string(kProjectChanged));
        }
        if (phase == Phase::Open) {
            then(*this, std::nullopt);
            return;
        }
        opening.push_back(std::move(then));
        if (phase == Phase::Opening) return;
        phase = Phase::Opening;
        const std::uint64_t session = generation;
        const std::uint64_t id = ++nextId;
        const Json initialize{{"jsonrpc", "2.0"},
                              {"id", id},
                              {"method", "initialize"},
                              {"params",
                               {{"protocolVersion", kProtocolVersion},
                                {"capabilities", Json::object()},
                                {"clientInfo",
                                 {{"name", "nodetool-timeline"}, {"version", QCoreApplication::applicationVersion().toStdString()}}}}}};
        const std::weak_ptr<app::Providers> weak = to;
        post(*to, initialize, [session, id, weak](State& s, nodetool::Result<app::McpAnswer> answer) {
            if (session != s.generation) return;
            if (!answer) {
                s.opened(errorText(answer.error()));
                return;
            }
            const auto response = responseOf(answer.value(), id);
            if (const auto* why = std::get_if<std::string>(&response)) {
                s.opened(*why);
                return;
            }
            const Json& message = std::get<Json>(response);
            if (const auto error = rpcErrorOf(message)) {
                s.opened("the endpoint refused the MCP session: " + error->message);
                return;
            }
            const auto to = weak.lock();
            if (!to) {
                s.opened(std::string(kProjectChanged));
                return;
            }
            const auto resultIt = message.find("result");
            const auto version = (resultIt != message.end() && resultIt->is_object())
                                     ? stringField(*resultIt, "protocolVersion")
                                     : std::nullopt;
            s.sessionId = answer.value().sessionId;
            s.protocolVersion = version ? std::string(*version) : std::string(kProtocolVersion);
            s.post(*to, Json{{"jsonrpc", "2.0"}, {"method", "notifications/initialized"}},
                   [session](State& s, nodetool::Result<app::McpAnswer> answer) {
                       if (session != s.generation) return;
                       if (!answer) {
                           s.opened(errorText(answer.error()));
                           return;
                       }
                       if (answer.value().status < 200 || answer.value().status >= 300) {
                           s.opened("the endpoint answered HTTP " + std::to_string(answer.value().status) + " to notifications/initialized");
                           return;
                       }
                       s.phase = Phase::Open;
                       s.opened(std::nullopt);
                   });
        });
    }

    // Sends one request in the session with the open project's endpoint, and
    // opens the session first. A stateful endpoint that lost the session (a
    // restart) answers 404: the request goes once more in a new session.
    void request(std::string method, Json params, Responded done, bool reopened = false) {
        const auto to = providers ? providers() : nullptr;
        if (!to) {
            done(*this, std::string(kNoProject));
            return;
        }
        const std::weak_ptr<app::Providers> weak = to;
        // NOLINTNEXTLINE(clang-analyzer-cplusplus.NewDeleteLeaks): the opening waiters own the callback until open() answers or the proxy goes.
        open(to, [weak, method = std::move(method), params = std::move(params), done = std::move(done), reopened](
                     State& s, std::optional<std::string> error) {
            if (error) {
                done(s, *error);
                return;
            }
            const auto endpoint = weak.lock();
            if (!endpoint) {
                done(s, std::string(kProjectChanged));
                return;
            }
            const std::uint64_t id = ++s.nextId;
            const std::uint64_t session = s.generation;
            const Json message{{"jsonrpc", "2.0"}, {"id", id}, {"method", method}, {"params", params}};
            s.post(*endpoint, message, [id, session, method, params, done, reopened](State& s, nodetool::Result<app::McpAnswer> answer) {
                if (!answer) {
                    done(s, errorText(answer.error()));
                    return;
                }
                if (answer.value().status == 404 && !reopened && session == s.generation && s.phase == Phase::Open) {
                    ++s.generation;
                    s.phase = Phase::Closed;
                    s.sessionId.clear();
                    s.protocolVersion.clear();
                    s.request(method, params, done, true);
                    return;
                }
                done(s, responseOf(answer.value(), id));
            });
        });
    }

    // The list in progress ended: each listNow caller goes on.
    void listEnded() {
        auto waiting = std::exchange(listWaiters, {});
        for (auto& [key, then] : waiting) then();
    }

    // Reads the endpoint's tools/list, page by page, and keeps the forwarded names.
    void list(const std::shared_ptr<app::Providers>& to) {
        listed = to;
        listing = true;
        listPage(Json::array(), std::nullopt, 0);
    }

    void listPage(Json found, const std::optional<std::string>& cursor, int page) {
        Json params = Json::object();
        if (cursor) params["cursor"] = *cursor;
        request("tools/list", std::move(params), [found = std::move(found), page](State& s, Response response) mutable {
            const auto failed = [&s](const std::string& why) {
                s.listing = false;
                s.listFailed = true;
                qWarning().noquote() << "MCP: the provider tools were not listed:" << QString::fromStdString(why);
                s.listEnded();
            };
            if (const auto* why = std::get_if<std::string>(&response)) {
                failed(*why);
                return;
            }
            const Json& message = std::get<Json>(response);
            if (const auto error = rpcErrorOf(message)) {
                failed(error->message);
                return;
            }
            if (const auto resultIt = message.find("result"); resultIt != message.end() && resultIt->is_object()) {
                const Json& result = *resultIt;
                if (const auto tools = result.find("tools"); tools != result.end() && tools->is_array()) {
                    for (const auto& tool : *tools) {
                        if (const auto name = stringField(tool, "name"); name && handles(*name)) found.push_back(tool);
                    }
                }
                if (const auto next = stringField(result, "nextCursor"); next && page + 1 < kMaxListPages) {
                    s.listPage(std::move(found), std::string(*next), page + 1);
                    return;
                }
            }
            s.listing = false;
            s.listFailed = false;
            if (found != s.tools) {
                s.tools = std::move(found);
                emit s.owner->toolsChanged();
            }
            s.listEnded();
        });
    }

    // The input properties of a listed tool, or null.
    const Json* propertiesOf(const std::string& name) const {
        for (const auto& tool : tools) {
            const auto toolName = stringField(tool, "name");
            if (!toolName || *toolName != name) continue;
            const auto schema = tool.find("inputSchema");
            if (schema == tool.end() || !schema->is_object()) return nullptr;
            const auto properties = schema->find("properties");
            return properties != schema->end() && properties->is_object() ? &*properties : nullptr;
        }
        return nullptr;
    }
};

TimelineMcpProxy::TimelineMcpProxy(ProvidersGetter providers, QObject* parent)
    : QObject(parent), m_state(std::make_unique<State>(*this, std::move(providers))) {}

TimelineMcpProxy::~TimelineMcpProxy() = default;

bool TimelineMcpProxy::handles(std::string_view name) { return std::ranges::find(kForwarded, name) != kForwarded.end(); }

const TimelineMcpProxy::Json& TimelineMcpProxy::tools() const { return m_state->tools; }

void TimelineMcpProxy::restore(const Json& tools) {
    Json kept = Json::array();
    if (tools.is_array()) {
        for (const auto& tool : tools) {
            if (const auto name = stringField(tool, "name"); name && handles(*name)) kept.push_back(tool);
        }
    }
    if (kept == m_state->tools) return;
    m_state->tools = std::move(kept);
    emit toolsChanged();
}

void TimelineMcpProxy::refreshIfReady() {
    State& s = *m_state;
    if (s.listing) return;
    const auto to = s.providers ? s.providers() : nullptr;
    // A host that has not started its sidecar waits: listing would start it (sidecar.md, rule R3).
    if (!to || s.listed.lock() == to || !to->ready()) return;
    s.list(to);
}

void TimelineMcpProxy::listNow(std::chrono::milliseconds wait, std::function<void()> then) {
    State& s = *m_state;
    const auto to = s.providers ? s.providers() : nullptr;
    if (!to) {
        then();
        return;
    }
    const std::uint64_t key = ++s.nextWaiter;
    s.listWaiters.emplace(key, std::move(then));
    // A list in progress answers this caller too. Else list now: the request starts the endpoint.
    if (!s.listing) s.list(to);
    // The proxy is the timer's context: the timer stops with it.
    QTimer::singleShot(wait, this, [this, key] {
        auto waiter = m_state->listWaiters.extract(key);
        if (!waiter.empty()) waiter.mapped()();
    });
}

void TimelineMcpProxy::callTool(const std::string& name, Json arguments, core::ToolProvider::CallDone done) {
    State& s = *m_state;
    if (!arguments.is_object()) arguments = Json::object();
    const Json* properties = s.propertiesOf(name);
    for (const char* key : kRouting) {
        if (properties == nullptr || !properties->contains(key)) arguments.erase(key);
    }
    s.request("tools/call", Json{{"name", name}, {"arguments", std::move(arguments)}},
              // NOLINTNEXTLINE(bugprone-exception-escape): the closure's implicit move moves a string and a std::function, which do not throw
              [name, done = std::move(done)](State& s, State::Response response) {
                  if (const auto* why = std::get_if<std::string>(&response)) {
                      done(core::errorResult(name + " did not reach NodeTool's provider tools: " + *why));
                      return;
                  }
                  // The endpoint answered, so it runs: a list that failed before can be read now.
                  if (s.listFailed) s.listed.reset();
                  s.owner->refreshIfReady();
                  const Json& message = std::get<Json>(response);
                  if (auto error = rpcErrorOf(message)) {
                      done(std::move(*error));
                      return;
                  }
                  const auto resultIt = message.find("result");
                  done(resultIt != message.end() ? *resultIt : Json::object());
              });
}

}  // namespace nt::mcp
