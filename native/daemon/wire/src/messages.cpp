#include "nodetool/daemon/wire/messages.h"

#include "nodetool/daemon/wire/frame.h"

#include "json_read.h"

#include <algorithm>
#include <utility>

namespace nodetool::daemon::wire {
namespace {

using nlohmann::json;
using namespace detail;

bool isLowerHex32(std::string_view s) {
    return s.size() == 32 && std::all_of(s.begin(), s.end(), [](char c) {
        return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
    });
}

ProtocolRange readRange(const json& j) {
    object(j, "protocol");
    ProtocolRange r{u32(require(j, "min"), "protocol.min"), u32(require(j, "max"), "protocol.max")};
    if (r.min > r.max) fail("protocol", "min is above max");
    return r;
}

Limits readLimits(const json& j) {
    object(j, "limits");
    return Limits{u64(require(j, "maxPayloadBytes"), "limits.maxPayloadBytes"),
                  u64(require(j, "maxRequests"), "limits.maxRequests"),
                  u64(require(j, "maxInboundBytes"), "limits.maxInboundBytes"),
                  u64(require(j, "maxOutboundBytes"), "limits.maxOutboundBytes"),
                  u64(require(j, "eventQueue"), "limits.eventQueue")};
}

WireError readWireError(const json& j) {
    object(j, "error");
    const auto text = str(require(j, "code"), "error.code");
    const auto code = parseErrorCode(text).value_or(ErrorCode::Internal);
    WireError e;
    e.code = code;
    if (const json* m = find(j, "message")) e.message = str(*m, "error.message");
    e.retryable = find(j, "retryable") ? boolean(*find(j, "retryable"), "error.retryable") : defaultRetryable(code);
    if (const json* d = find(j, "data")) e.data = *d;
    return e;
}

void writeWireError(json& out, const WireError& e) {
    out["code"] = toString(e.code);
    out["message"] = e.message;
    out["retryable"] = e.retryable;
    if (!e.data.is_null()) out["data"] = e.data;
}

Cursor readCursor(const json& j) {
    object(j, "since");
    return Cursor{str(require(j, "epoch"), "cursor.epoch"), u64(require(j, "seq"), "cursor.seq")};
}

std::optional<Change> parseChange(std::string_view text) {
    for (auto c : {Change::Created, Change::Updated, Change::Deleted, Change::Resync, Change::Revoked, Change::UiHint}) {
        if (toString(c) == text) return c;
    }
    return std::nullopt;
}

ChangeEvent readChangeEvent(const json& j) {
    object(j, "event");
    ChangeEvent e;
    e.kind = str(require(j, "kind"), "event.kind");
    e.id = str(require(j, "id"), "event.id");
    e.projectId = optStr(j, "projectId");
    const auto change = parseChange(str(require(j, "change"), "event.change"));
    if (!change) fail("event.change", "unknown change");
    e.change = *change;
    if (const json* r = find(j, "revision"); r && !r->is_null()) {
        object(*r, "event.revision");
        Revision rev{str(require(*r, "updatedAt"), "revision.updatedAt"), std::nullopt, std::nullopt};
        if (const json* sv = find(*r, "schemaVersion"); sv && !sv->is_null()) rev.schemaVersion = i64(*sv, "revision.schemaVersion");
        if (const json* rv = find(*r, "rev"); rv && !rv->is_null()) rev.rev = i64(*rv, "revision.rev");
        e.revision = std::move(rev);
    }
    if (const json* w = find(j, "writerInstance"); w && !w->is_null()) e.writerInstance = str(*w, "event.writerInstance");
    if (const json* o = find(j, "ownerId"); o && !o->is_null()) e.ownerId = str(*o, "event.ownerId");
    if (const json* ops = find(j, "ops"); ops && !ops->is_null()) {
        if (!ops->is_array()) fail("event.ops", "must be a list");
        e.ops = *ops;
    }
    if (const json* br = find(j, "baseRev"); br && !br->is_null()) e.baseRev = i64(*br, "event.baseRev");
    if (const json* mut = find(j, "mutationId"); mut && !mut->is_null()) e.mutationId = str(*mut, "event.mutationId");
    if (const json* dj = find(j, "deltaJson"); dj && !dj->is_null()) e.deltaJson = str(*dj, "event.deltaJson");
    if (const json* tt = find(j, "transitionType"); tt && !tt->is_null()) e.transitionType = str(*tt, "event.transitionType");
    if (const json* hist = find(j, "history"); hist && !hist->is_null()) e.history = object(*hist, "event.history");
    if (const json* dom = find(j, "deltaOmitted"); dom && !dom->is_null()) e.deltaOmitted = boolean(*dom, "event.deltaOmitted");
    if (const json* hint = find(j, "uiHint"); hint && !hint->is_null()) {
        const json& rawHint = object(*hint, "event.uiHint");
        const std::string hintType = str(require(rawHint, "hintType"), "event.uiHint.hintType");
        const json& payload = object(require(rawHint, "payload"), "event.uiHint.payload");
        e.uiHint = {{"hintType", hintType}, {"payload", payload}};
    }
    return e;
}

ChangeEvent readWriteEvent(const json& j) {
    object(j, "event");
    ChangeEvent e;
    e.kind = str(require(j, "kind"), "event.kind");
    if (e.kind.empty()) fail("event.kind", "must not be empty");
    e.id = str(require(j, "id"), "event.id");
    e.projectId = optStr(j, "projectId");
    const auto change = parseChange(str(require(j, "change"), "event.change"));
    if (!change || *change == Change::UiHint) fail("event.change", "unknown change");
    e.change = *change;
    if (const json* r = find(j, "revision"); r && !r->is_null()) {
        object(*r, "event.revision");
        Revision rev{str(require(*r, "updatedAt"), "revision.updatedAt"), std::nullopt, std::nullopt};
        if (const json* sv = find(*r, "schemaVersion"); sv && !sv->is_null()) rev.schemaVersion = i64(*sv, "revision.schemaVersion");
        if (const json* rv = find(*r, "rev"); rv && !rv->is_null()) rev.rev = i64(*rv, "revision.rev");
        e.revision = std::move(rev);
    }
    if (const json* ops = find(j, "ops"); ops && !ops->is_null()) {
        if (!ops->is_array()) fail("event.ops", "must be a list");
        e.ops = *ops;
    }
    return e;
}

} // namespace

std::optional<std::uint32_t> negotiate(ProtocolRange a, ProtocolRange b) noexcept {
    const auto lo = std::max(a.min, b.min);
    const auto hi = std::min(a.max, b.max);
    if (lo > hi) return std::nullopt;
    return hi;
}

Result<void> validate(const Limits& limits) {
    if (limits.maxPayloadBytes > kMaxPayloadBytesLimit) {
        return Error{Errc::Invalid, "limits.maxPayloadBytes is above the u32 frame bound", {}};
    }
    if (limits.maxInboundBytes < limits.maxPayloadBytes) {
        return Error{Errc::Invalid, "limits.maxInboundBytes is below limits.maxPayloadBytes", {}};
    }
    if (limits.maxRequests == 0) return Error{Errc::Invalid, "limits.maxRequests is 0", {}};
    return {};
}

std::string_view toString(Change change) noexcept {
    switch (change) {
    case Change::Created: return "created";
    case Change::Updated: return "updated";
    case Change::Deleted: return "deleted";
    case Change::Resync: return "resync";
    case Change::Revoked: return "revoked";
    case Change::UiHint: return "ui_hint";
    }
    return "updated";
}

json toJson(const Hello& v) {
    json app;
    if (v.app.kind == AppIdentity::Kind::Trusted) {
        app = {{"kind", "trusted"}, {"name", v.app.name}};
    } else {
        app = {{"kind", "mini"}, {"id", v.app.id}, {"manifestPath", v.app.manifestPath}, {"manifestHash", v.app.manifestHash}};
    }
    json out = {
        {"protocol", {{"min", v.protocol.min}, {"max", v.protocol.max}}},
        {"client", {{"name", v.client.name}, {"version", v.client.version}, {"pid", v.client.pid},
                    {"daemonVersion", v.client.daemonVersion}}},
        {"database", v.database},
        {"instance", v.instance},
        {"userId", v.userId},
        {"app", std::move(app)},
        {"want", v.want},
    };
    if (v.projectId) out["projectId"] = *v.projectId;
    return out;
}

json toJson(const Limits& v) {
    return {{"maxPayloadBytes", v.maxPayloadBytes}, {"maxRequests", v.maxRequests},
            {"maxInboundBytes", v.maxInboundBytes}, {"maxOutboundBytes", v.maxOutboundBytes},
            {"eventQueue", v.eventQueue}};
}

json toJson(const Welcome& v) {
    json out = {
        {"protocol", v.protocol},
        {"daemon", {{"version", v.daemon.version}, {"pid", v.daemon.pid}, {"instanceId", v.daemon.instanceId}}},
        {"database", v.database},
        {"dataDir", v.dataDir},
        {"session", v.session},
        {"schemaVersion", v.schemaVersion ? json(*v.schemaVersion) : json(nullptr)},
        {"capabilities", v.capabilities},
        {"grants", v.grants},
        {"limits", toJson(v.limits)},
        {"idleTimeoutMs", v.idleTimeoutMs},
    };
    if (v.vectorDatabase) out["vectorDatabase"] = *v.vectorDatabase;
    return out;
}

json toJson(const Request& v) {
    return {{"id", v.id}, {"method", v.method}, {"priority", static_cast<int>(v.priority)}, {"params", v.params}};
}

json toJson(const WireError& v) {
    json out = json::object();
    writeWireError(out, v);
    return out;
}

json toJson(const Response& v) {
    if (v.error) return {{"id", v.id}, {"ok", false}, {"error", toJson(*v.error)}};
    return {{"id", v.id}, {"ok", true}, {"result", v.result}};
}

json toJson(const Cancel& v) { return {{"id", v.id}}; }

json toJson(const Goodbye& v) {
    json out = json::object();
    if (v.reason) out["reason"] = *v.reason;
    if (v.successorVersion) out["successorVersion"] = *v.successorVersion;
    if (v.error) writeWireError(out, *v.error);
    return out;
}

json toJson(const Retire& v) { return {{"reason", v.reason}, {"successorVersion", v.successorVersion}}; }

json toJson(const Cursor& v) { return {{"epoch", v.epoch}, {"seq", v.seq}}; }

json toJson(const SubscribeParams& v) {
    json out = {{"kinds", v.kinds}};
    if (v.projectId) out["projectId"] = *v.projectId;
    if (v.id) out["id"] = *v.id;
    if (v.since) out["since"] = toJson(*v.since);
    return out;
}

json toJson(const SubscribeResult& v) {
    return {{"sub", v.sub}, {"epoch", v.epoch}, {"head", v.head}, {"resync", v.resync}};
}

json toJson(const UnsubscribeParams& v) { return {{"sub", v.sub}}; }

json toJson(const ChangeEvent& v) {
    json revision = nullptr;
    if (v.revision) {
        revision = {{"updatedAt", v.revision->updatedAt}, {"schemaVersion", nullptr}};
        if (v.revision->schemaVersion) revision["schemaVersion"] = *v.revision->schemaVersion;
        if (v.revision->rev) revision["rev"] = *v.revision->rev;
    }
    json out = {{"kind", v.kind}, {"id", v.id}, {"projectId", v.projectId ? json(*v.projectId) : json(nullptr)},
                {"change", toString(v.change)}, {"revision", std::move(revision)},
                {"writerInstance", v.writerInstance}, {"ownerId", v.ownerId}};
    if (v.ops) out["ops"] = *v.ops;
    if (v.baseRev) out["baseRev"] = *v.baseRev;
    if (!v.mutationId.empty()) out["mutationId"] = v.mutationId;
    if (v.deltaJson) out["deltaJson"] = *v.deltaJson;
    if (!v.transitionType.empty()) out["transitionType"] = v.transitionType;
    if (v.history.is_object()) out["history"] = v.history;
    if (v.deltaOmitted) out["deltaOmitted"] = true;
    if (v.uiHint.is_object()) out["uiHint"] = v.uiHint;
    return out;
}

json toJson(const EventFrame& v) {
    return {{"sub", v.sub}, {"seq", v.seq}, {"prev", v.prev}, {"event", v.event ? toJson(*v.event) : json(nullptr)}};
}

Result<Hello> parseHello(const json& h) {
    return guarded([&] {
        object(h, "hello");
        Hello v;
        v.protocol = readRange(require(h, "protocol"));
        const json& c = object(require(h, "client"), "client");
        v.client = {str(require(c, "name"), "client.name"), str(require(c, "version"), "client.version"),
                    i64(require(c, "pid"), "client.pid"), str(require(c, "daemonVersion"), "client.daemonVersion")};
        v.database = str(require(h, "database"), "database");
        v.instance = str(require(h, "instance"), "instance");
        if (!isLowerHex32(v.instance)) fail("instance", "expected 32 lowercase hex characters");
        v.userId = str(require(h, "userId"), "userId");
        const json& a = object(require(h, "app"), "app");
        const auto kind = str(require(a, "kind"), "app.kind");
        if (kind == "trusted") {
            v.app.kind = AppIdentity::Kind::Trusted;
            v.app.name = str(require(a, "name"), "app.name");
        } else if (kind == "mini") {
            v.app.kind = AppIdentity::Kind::Mini;
            v.app.id = str(require(a, "id"), "app.id");
            v.app.manifestPath = str(require(a, "manifestPath"), "app.manifestPath");
            v.app.manifestHash = str(require(a, "manifestHash"), "app.manifestHash");
        } else {
            fail("app.kind", "expected trusted or mini");
        }
        v.projectId = optStr(h, "projectId");
        if (const json* w = find(h, "want")) v.want = strings(*w, "want");
        return v;
    });
}

Result<Limits> parseLimits(const json& value) {
    return guarded([&] { return readLimits(value); });
}

Result<Welcome> parseWelcome(const json& h) {
    return guarded([&] {
        object(h, "welcome");
        Welcome v;
        v.protocol = u32(require(h, "protocol"), "protocol");
        const json& d = object(require(h, "daemon"), "daemon");
        v.daemon = {str(require(d, "version"), "daemon.version"), i64(require(d, "pid"), "daemon.pid"),
                    str(require(d, "instanceId"), "daemon.instanceId")};
        v.database = str(require(h, "database"), "database");
        v.dataDir = str(require(h, "dataDir"), "dataDir");
        v.vectorDatabase = optStr(h, "vectorDatabase");
        v.session = u64(require(h, "session"), "session");
        if (const json& version = require(h, "schemaVersion"); !version.is_null()) v.schemaVersion = str(version, "schemaVersion");
        v.capabilities = strings(require(h, "capabilities"), "capabilities");
        v.grants = object(require(h, "grants"), "grants");
        v.limits = readLimits(require(h, "limits"));
        if (const json* t = find(h, "idleTimeoutMs")) v.idleTimeoutMs = u64(*t, "idleTimeoutMs");
        return v;
    });
}

Result<Request> parseRequest(const json& h) {
    return guarded([&] {
        object(h, "request");
        Request v;
        v.id = u64(require(h, "id"), "id");
        if (v.id == 0) fail("id", "request ids start at 1");
        v.method = str(require(h, "method"), "method");
        if (const json* p = find(h, "priority")) {
            const auto n = u64(*p, "priority");
            if (n > 2) fail("priority", "expected 0, 1 or 2");
            v.priority = static_cast<Priority>(n);
        }
        if (const json* p = find(h, "params")) v.params = object(*p, "params");
        return v;
    });
}

Result<WireError> parseWireError(const json& value) {
    return guarded([&] { return readWireError(value); });
}

Result<Response> parseResponse(const json& h) {
    return guarded([&] {
        object(h, "response");
        Response v;
        v.id = u64(require(h, "id"), "id");
        if (boolean(require(h, "ok"), "ok")) {
            if (const json* r = find(h, "result")) v.result = *r;
        } else {
            v.error = readWireError(require(h, "error"));
        }
        return v;
    });
}

Result<Cancel> parseCancel(const json& h) {
    return guarded([&] { return Cancel{u64(require(object(h, "cancel"), "id"), "id")}; });
}

Result<Goodbye> parseGoodbye(const json& h) {
    return guarded([&] {
        object(h, "goodbye");
        Goodbye v;
        v.reason = optStr(h, "reason");
        v.successorVersion = optStr(h, "successorVersion");
        if (find(h, "code")) v.error = readWireError(h);
        return v;
    });
}

Result<Retire> parseRetire(const json& h) {
    return guarded([&] {
        object(h, "retire");
        return Retire{str(require(h, "reason"), "reason"), str(require(h, "successorVersion"), "successorVersion")};
    });
}

Result<Cursor> parseCursor(const json& value) {
    return guarded([&] { return readCursor(value); });
}

Result<SubscribeParams> parseSubscribeParams(const json& p) {
    return guarded([&] {
        object(p, "params");
        SubscribeParams v;
        v.kinds = strings(require(p, "kinds"), "kinds");
        v.projectId = optStr(p, "projectId");
        v.id = optStr(p, "id");
        if (const json* s = find(p, "since"); s && !s->is_null()) v.since = readCursor(*s);
        return v;
    });
}

Result<SubscribeResult> parseSubscribeResult(const json& r) {
    return guarded([&] {
        object(r, "result");
        return SubscribeResult{u64(require(r, "sub"), "sub"), str(require(r, "epoch"), "epoch"),
                               u64(require(r, "head"), "head"), boolean(require(r, "resync"), "resync")};
    });
}

Result<UnsubscribeParams> parseUnsubscribeParams(const json& p) {
    return guarded([&] { return UnsubscribeParams{u64(require(object(p, "params"), "sub"), "sub")}; });
}

Result<ChangeEvent> parseChangeEvent(const json& value) {
    return guarded([&] { return readChangeEvent(value); });
}

Result<ChangeEvent> parseWriteEvent(const json& value) {
    return guarded([&] { return readWriteEvent(value); });
}

Result<std::vector<ChangeEvent>> parseWriteEvents(const json& value) {
    return guarded([&] {
        if (!value.is_array()) fail("events", "expected an array");
        std::vector<ChangeEvent> out;
        out.reserve(value.size());
        for (const auto& item : value) out.push_back(readWriteEvent(item));
        return out;
    });
}

Result<EventFrame> parseEventFrame(const json& h) {
    return guarded([&] {
        object(h, "event frame");
        EventFrame v;
        v.sub = u64(require(h, "sub"), "sub");
        v.seq = u64(require(h, "seq"), "seq");
        v.prev = u64(require(h, "prev"), "prev");
        if (const json& e = require(h, "event"); !e.is_null()) v.event = readChangeEvent(e);
        return v;
    });
}

} // namespace nodetool::daemon::wire
