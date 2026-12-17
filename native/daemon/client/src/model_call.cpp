#include "nodetool/daemon/model_call.h"

#include "facade_util.h"
#include "nodetool/daemon/generic_ops.h"

#include "nodetool/daemon/wire/errors.h"

#include <utility>

namespace nodetool::daemon {
namespace {

using Json = nlohmann::json;

// The wire code of a client Errc (4.5), for the guest's error.
std::string_view codeOf(Errc code) noexcept {
    switch (code) {
    case Errc::NotFound: return "not_found";
    case Errc::Conflict: return "conflict";
    case Errc::NotGranted: return "grant_denied";
    case Errc::Invalid: return "validation";
    case Errc::Cancelled: return "cancelled";
    case Errc::Timeout: return "timeout";
    case Errc::Offline: return "offline";
    case Errc::Unauthorized: return "unauthorized";
    case Errc::Busy: return "busy";
    case Errc::Corrupt: return "corrupt";
    case Errc::Unsupported: return "unsupported";
    case Errc::SchemaMismatch: return "schema_mismatch";
    default: return "internal";
    }
}

std::string failure(const Error& error) {
    return Json{{"code", codeOf(error.code)}, {"message", error.message}, {"subject", error.subject}}.dump();
}

} // namespace

ModelCall modelCall(const std::shared_ptr<Client>& client) {
    return [weak = std::weak_ptr<Client>(client)](std::string method, std::string paramsJson, std::string payload,
                                                  ModelCallDone done) {
        if (!done) return;
        const auto self = weak.lock();
        if (!self) {
            done(false, failure(Error{Errc::Cancelled, "the daemon client is gone", {}}));
            return;
        }
        Json params = paramsJson.empty() ? Json::object() : Json::parse(paramsJson, nullptr, false);
        if (!params.is_object()) {
            done(false, failure(Error{Errc::Invalid, "the params of " + method + " are not a JSON object", "params"}));
            return;
        }
        (void)callGenericOrLegacy(self, self->workLane(), std::move(method), std::move(params), detail::bytesOf(payload))
            .forward([done = std::move(done)](Result<Reply> reply) {
                if (!reply) {
                    done(false, failure(reply.error()));
                    return;
                }
                Json body = reply.value().payload.view().empty()
                    ? Json(nullptr)
                    : Json::parse(detail::textOf(reply.value().payload), nullptr, false);
                if (body.is_discarded()) body = nullptr;
                done(true, Json{{"result", std::move(reply.value().result)}, {"payload", std::move(body)}}.dump());
            });
    };
}

} // namespace nodetool::daemon
