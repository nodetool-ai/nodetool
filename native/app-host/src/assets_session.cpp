// The Remote asset group over a shared ServerSession: its tRPC calls, and
// POST /api/assets with a body that streams from the file. With an expected
// instance the request goes on the connection whose /ready answer proved the
// instance, as the session's own pinned requests do.

#include <nodetool/app_host/assets.h>
#include <nodetool/net/client.h>
#include <nodetool/net/egress.h>
#include <nodetool/session/identity.h>
#include <nodetool/session/session.h>

#include <nlohmann/json.hpp>

#include <QFileInfo>
#include <QString>

#include <algorithm>
#include <array>
#include <cctype>
#include <chrono>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <random>
#include <span>
#include <string>
#include <utility>
#include <vector>

namespace nodetool::app {
namespace {

using Json = nlohmann::json;
namespace fs = std::filesystem;

constexpr const char* kClientHeader = "native-session/0.1.0";
constexpr std::chrono::milliseconds kProbeTimeout{30000};

template<class T> Op<T> failed(Error error) {
    Completion<T> out;
    auto op = out.operation();
    out.complete(std::move(error));
    return op;
}

std::string randomHex(std::size_t digits) {
    static constexpr std::array<char, 16> kHex{'0', '1', '2', '3', '4', '5', '6', '7', '8', '9', 'a', 'b', 'c', 'd', 'e', 'f'};
    std::random_device random;
    std::uniform_int_distribution<int> digit(0, 15);
    std::string out;
    out.reserve(digits);
    for (std::size_t i = 0; i < digits; ++i) out += kHex.at(static_cast<std::size_t>(digit(random)));
    return out;
}

std::string lower(std::string_view text) {
    std::string out(text);
    std::transform(out.begin(), out.end(), out.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return out;
}

std::string_view trimmed(std::string_view text) {
    while (!text.empty() && (text.front() == ' ' || text.front() == '\t')) text.remove_prefix(1);
    while (!text.empty() && (text.back() == ' ' || text.back() == '\t' || text.back() == '\r')) text.remove_suffix(1);
    return text;
}

bool sameText(std::string_view a, std::string_view b) {
    if (a.size() != b.size()) return false;
    unsigned char diff = 0;
    for (std::size_t i = 0; i < a.size(); ++i) diff |= static_cast<unsigned char>(a[i] ^ b[i]);
    return diff == 0;
}

// A file name for the multipart header: no quote, backslash or line break.
std::string headerSafe(std::string name) {
    std::erase_if(name, [](char c) { return c == '"' || c == '\\' || c == '\r' || c == '\n'; });
    return name.empty() ? std::string("upload") : name;
}

// The server's error text of a refused POST: error.message, detail or message.
Error refusal(const net::Response& reply) {
    const auto view = reply.body.view();
    const std::string text(reinterpret_cast<const char*>(view.data()), view.size());  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 response bytes
    const int status = reply.head.status;
    std::string message;
    const Json parsed = Json::parse(text, nullptr, false);
    if (parsed.is_object()) {
        if (parsed.contains("error") && parsed["error"].is_object()) message = parsed["error"].value("message", std::string());
        else if (parsed.contains("detail") && parsed["detail"].is_string()) message = parsed["detail"].get<std::string>();
        else if (parsed.contains("message") && parsed["message"].is_string()) message = parsed["message"].get<std::string>();
    }
    if (message.empty()) message = "The server answered HTTP " + std::to_string(status) + ".";
    Errc code = Errc::Invalid;
    if (status == 401) code = Errc::Unauthorized;
    else if (status == 403) code = Errc::NotGranted;
    else if (status == 404) code = Errc::NotFound;
    else if (status == 409) code = Errc::Conflict;
    else if (status == 408 || status == 429 || status >= 500) code = Errc::Internal;
    return Error{code, std::move(message), {}, code == Errc::Internal};
}

// Checks the /ready answer to `challenge` and gives back the request to send
// on the same connection. Runs once, on the net::Client worker thread.
Result<net::Request> afterProof(const net::Response& ready, const std::string& expectedProof, net::Request next) {
    if (ready.head.status >= 300 && ready.head.status < 400) return Error{Errc::Offline, "refusing an identity redirect", {}, true};
    std::size_t proofs = 0;
    std::string_view proof;
    bool closes = false;
    for (const auto& header : ready.head.headers) {
        const std::string name = lower(header.name);
        if (name == "x-nodetool-instance-proof") {
            ++proofs;
            proof = trimmed(header.value);
        } else if (name == "connection" && lower(header.value).find("close") != std::string::npos) {
            closes = true;
        }
    }
    if (proofs != 1 || !sameText(expectedProof, proof) || ready.head.status < 200 || ready.head.status >= 300) {
        return Error{Errc::WrongServer, "refusing request: not the expected server instance", {}};
    }
    if (!ready.head.framed) return Error{Errc::Offline, "identity answer has no HTTP framing", {}, true};
    if (closes) return Error{Errc::Offline, "server connection closed before request", {}, true};
    next.headers.push_back({"Connection", "close"});
    return next;
}

// Sends `request` once the session authorized it. Completes `out` with the
// reply's JSON text. Runs on the session's auth thread or inline.
void send(const std::shared_ptr<session::ServerSession>& session, net::Request request, const Completion<std::string>& out,
          const Result<session::Authorization>& auth) {
    if (!auth) { out.complete(auth.error()); return; }
    if (!auth.value().token.empty()) request.headers.push_back({"Authorization", "Bearer " + auth.value().token});
    auto client = session->client();
    if (!client) { out.complete(Error{Errc::Offline, "the server session has no HTTP client", {}}); return; }
    Op<net::Response> reply = [&]() {
        if (session->expectedInstance().empty()) return client->send(std::move(request), out.stopToken());
        const std::string challenge = randomHex(64);
        net::Request probe;
        probe.method = "GET";
        probe.url = net::resolveRedirectUrl(request.url, "/ready") + "?challenge=" + challenge;
        probe.priority = request.priority;
        probe.credentialFreeProbe = true;
        probe.maxRedirects = 0;
        probe.egress = request.egress;
        probe.connectTimeout = kProbeTimeout;
        probe.timeout = kProbeTimeout;
        probe.headers.push_back({"X-Nodetool-Client", kClientHeader});
        probe.headers.push_back({"x-nodetool-instance-nonce", challenge});
        // Shared by the copies of the step builder, which the client may make. Used once.
        auto next = std::make_shared<net::Request>(std::move(request));
        const std::string proof = session::hmacSha256Hex(session->expectedInstance(), challenge);
        return client->pinnedExchange(
            std::move(probe), [next, proof](const net::Response& ready) { return afterProof(ready, proof, std::move(*next)); },
            out.stopToken());
    }();
    (void)std::move(reply).forward([out](Result<net::Response> answered) {
        if (!answered) { out.complete(answered.error()); return; }
        const auto& reply = answered.value();
        if (reply.head.status < 200 || reply.head.status >= 300) { out.complete(refusal(reply)); return; }
        const auto view = reply.body.view();
        out.complete(std::string(reinterpret_cast<const char*>(view.data()), view.size()));  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 response bytes
    });
}

// POST /api/assets as the web's createAsset does. With a file the body
// streams from it, with no overall timeout, so a large video can take as long
// as it needs.
Op<std::string> post(const std::shared_ptr<session::ServerSession>& session, std::string fields, std::string file,
                     std::string contentType, bool replace = false) {
    net::Request request;
    request.method = "POST";
    request.url = net::resolveRedirectUrl(session->baseUrl(), replace ? "/api/assets/replace" : "/api/assets");
    request.priority = Priority::Interactive;
    request.maxRedirects = 0;
    request.maxResponseBytes = std::uint64_t{64} << 20U;
    request.egress = session->egressPolicy();
    request.timeout = std::chrono::milliseconds(0);
    request.headers.push_back({"X-Nodetool-Client", kClientHeader});
    if (file.empty()) {
        request.headers.push_back({"Content-Type", "application/json"});
        std::vector<std::byte> body(fields.size());
        std::transform(fields.begin(), fields.end(), body.begin(), [](char c) { return static_cast<std::byte>(c); });
        request.body = Bytes(std::move(body));
    } else {
        if (contentType.find_first_of("\r\n\0", 0, 3) != std::string::npos) {
            return failed<std::string>(Error{Errc::Invalid, "Invalid content type.", {}});
        }
        std::error_code error;
        const fs::path path = fs::path(std::u8string_view(reinterpret_cast<const char8_t*>(file.data()), file.size()));  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 path
        const auto size = fs::file_size(path, error);
        // Touched only by the net::Client worker thread that runs the body reader.
        struct Body {
            std::string prefix;
            std::ifstream file;
            std::string suffix;
            std::uint64_t size = 0;
            std::uint64_t read = 0;
            std::size_t prefixAt = 0;
            std::size_t suffixAt = 0;
        };
        // Shared by the copies of the body reader, which net::Client may make.
        auto body = std::make_shared<Body>();
        if (!error) body->file.open(path, std::ios::binary);
        if (error || !body->file) return failed<std::string>(Error{Errc::NotFound, "Cannot read " + file, file});
        const std::string boundary = "----NodeToolAssets" + randomHex(32);
        body->prefix = "--" + boundary + "\r\nContent-Disposition: form-data; name=\"json\"\r\n\r\n" + fields + "\r\n--" + boundary +
                       "\r\nContent-Disposition: form-data; name=\"file\"; filename=\"" +
                       headerSafe(QFileInfo(QString::fromStdString(file)).fileName().toStdString()) + "\"\r\n" +
                       (contentType.empty() ? std::string() : "Content-Type: " + contentType + "\r\n") + "\r\n";
        body->suffix = "\r\n--" + boundary + "--\r\n";
        body->size = size;
        request.contentLength = body->prefix.size() + size + body->suffix.size();
        request.headers.push_back({"Content-Type", "multipart/form-data; boundary=" + boundary});
        request.bodyReader = [body](std::span<std::byte> out, net::StreamControl) -> net::BodyReadResult {
            auto* to = reinterpret_cast<char*>(out.data());  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): byte buffer of the request body
            std::size_t written = 0;
            const auto copy = [&](const std::string& from, std::size_t& at) {
                const std::size_t take = std::min(out.size() - written, from.size() - at);
                std::copy_n(from.data() + at, take, to + written);
                at += take;
                written += take;
            };
            copy(body->prefix, body->prefixAt);
            if (written < out.size() && body->read < body->size) {
                const auto want = static_cast<std::streamsize>(std::min<std::uint64_t>(out.size() - written, body->size - body->read));
                body->file.read(to + written, want);
                const auto got = body->file.gcount();
                if (got <= 0) return {.bytes = 0, .eof = false, .pause = false, .abort = true};
                body->read += static_cast<std::uint64_t>(got);
                written += static_cast<std::size_t>(got);
            }
            if (body->read == body->size) copy(body->suffix, body->suffixAt);
            const bool end = body->prefixAt == body->prefix.size() && body->read == body->size && body->suffixAt == body->suffix.size();
            return {.bytes = written, .eof = end, .pause = false, .abort = false};
        };
    }
    Completion<std::string> out;
    auto result = out.operation();
    // The authorization callback runs once, inline or on the session's auth thread.
    session->authorize(
        [session, request = std::move(request), out](Result<session::Authorization> auth) mutable {
            send(session, std::move(request), out, auth);
        },
        out.stopToken());
    return result;
}

}  // namespace

namespace assets {

std::shared_ptr<Assets> server(std::shared_ptr<session::ServerSession> session, std::weak_ptr<rows::Rows> rows) {
    return server(
        [session](std::string procedure, std::string input, bool mutation) {
            return session->callTrpc(std::move(procedure), std::move(input), mutation);
        },
        [session](std::string fields, std::string file, std::string contentType) {
            return post(session, std::move(fields), std::move(file), std::move(contentType));
        }, std::move(rows),
        [session](std::string fields, std::string file, std::string contentType) {
            return post(session, std::move(fields), std::move(file), std::move(contentType), true);
        });
}

}  // namespace assets

}  // namespace nodetool::app
