// Server Documents against a loopback server that answers in the tRPC router's
// wire format, including /ready HMAC-SHA256 instance proof on the same connection.
#include <nodetool/documents/server.h>
#include <nodetool/session/identity.h>

#include "test_platform.h"

#include <nlohmann/json.hpp>

#include <algorithm>
#include <array>
#include <atomic>
#include <bit>
#include <cctype>
#include <charconv>
#include <chrono>
#include <condition_variable>
#include <cstdint>
#include <cstring>
#include <iostream>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <stop_token>
#include <string>
#include <string_view>
#include <thread>
#include <utility>
#include <vector>

using namespace nodetool;
using namespace nodetool::documents;
namespace tp = nodetool::documents::test_platform;
using Json = nlohmann::json;
#define CHECK(x) do { if (!(x)) throw std::runtime_error(#x); } while (false)

namespace {

constexpr std::string_view kMutation = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
constexpr std::string_view kReplayed = "cccccccccccccccccccccccccccccccc";
constexpr std::string_view kSecret = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";

struct SampleDoc {
    std::string raw;
};

Bytes jsonBytes(const char* text) {
    const auto view = std::as_bytes(std::span(text, std::strlen(text)));
    return Bytes(std::vector<std::byte>(view.begin(), view.end()));
}

std::string textOf(const Bytes& b) {
    const auto view = b.view();
    return {reinterpret_cast<const char*>(view.data()), view.size()};
}

std::string toLowerAscii(std::string_view s) {
    std::string out(s);
    std::ranges::transform(out, out.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return out;
}

std::string trimAscii(std::string_view s) {
    const auto first = s.find_first_not_of(" \t\r\n");
    if (first == std::string_view::npos) return {};
    const auto last = s.find_last_not_of(" \t\r\n");
    return std::string(s.substr(first, last - first + 1));
}

int hexValue(char c) noexcept {
    if (c >= '0' && c <= '9') return c - '0';
    if (c >= 'a' && c <= 'f') return 10 + (c - 'a');
    if (c >= 'A' && c <= 'F') return 10 + (c - 'A');
    return -1;
}

std::string percentDecode(std::string_view encoded) {
    std::string out;
    out.reserve(encoded.size());
    for (std::size_t i = 0; i < encoded.size(); ++i) {
        if (encoded[i] == '%' && i + 2 < encoded.size()) {
            const int hi = hexValue(encoded[i + 1]);
            const int lo = hexValue(encoded[i + 2]);
            if (hi >= 0 && lo >= 0) {
                const unsigned decoded = (static_cast<unsigned>(hi) << 4U) | static_cast<unsigned>(lo);
                out.push_back(static_cast<char>(decoded));
                i += 2;
                continue;
            }
        }
        if (encoded[i] == '+') {
            out.push_back(' ');
        } else {
            out.push_back(encoded[i]);
        }
    }
    return out;
}

std::string queryParam(std::string_view target, std::string_view key) {
    const auto q = target.find('?');
    if (q == std::string_view::npos) return {};
    std::string_view query = target.substr(q + 1);
    while (!query.empty()) {
        const auto amp = query.find('&');
        const std::string_view part = query.substr(0, amp);
        const auto eq = part.find('=');
        if (eq != std::string_view::npos && part.substr(0, eq) == key) {
            return percentDecode(part.substr(eq + 1));
        }
        if (amp == std::string_view::npos) break;
        query.remove_prefix(amp + 1);
    }
    return {};
}

std::string pathOfTarget(std::string_view target) {
    const auto q = target.find('?');
    return std::string(target.substr(0, q));
}

std::string jsonString(const Json& obj, std::string_view key) {
    if (!obj.is_object()) return {};
    const auto it = obj.find(key);
    if (it == obj.end() || !it->is_string()) return {};
    return it->get<std::string>();
}

std::array<std::uint8_t, 20> sha1Digest(std::string_view input) {
    std::array<std::uint32_t, 5> h = {
        0x67452301U, 0xEFCDAB89U, 0x98BADCFEU, 0x10325476U, 0xC3D2E1F0U,
    };
    std::vector<std::uint8_t> msg(input.size());
    if (!input.empty()) std::memcpy(msg.data(), input.data(), input.size());
    const std::uint64_t bitLen = static_cast<std::uint64_t>(msg.size()) * 8U;
    msg.push_back(0x80U);
    while ((msg.size() % 64U) != 56U) msg.push_back(0x00U);
    for (int i = 7; i >= 0; --i) {
        msg.push_back(static_cast<std::uint8_t>((bitLen >> static_cast<unsigned>(i * 8)) & 0xFFU));
    }
    for (std::size_t chunk = 0; chunk < msg.size(); chunk += 64U) {
        std::array<std::uint32_t, 80> w{};
        for (std::size_t i = 0; i < 16U; ++i) {
            const std::size_t off = chunk + i * 4U;
            w[i] = (static_cast<std::uint32_t>(msg[off]) << 24U) |
                   (static_cast<std::uint32_t>(msg[off + 1U]) << 16U) |
                   (static_cast<std::uint32_t>(msg[off + 2U]) << 8U) |
                   static_cast<std::uint32_t>(msg[off + 3U]);
        }
        for (std::size_t i = 16U; i < 80U; ++i) {
            w[i] = std::rotl(w[i - 3U] ^ w[i - 8U] ^ w[i - 14U] ^ w[i - 16U], 1);
        }
        std::uint32_t a = h[0], b = h[1], c = h[2], d = h[3], e = h[4];
        for (std::size_t i = 0; i < 80U; ++i) {
            std::uint32_t f = 0, k = 0;
            if (i < 20U) { f = (b & c) | ((~b) & d); k = 0x5A827999U; }
            else if (i < 40U) { f = b ^ c ^ d; k = 0x6ED9EBA1U; }
            else if (i < 60U) { f = (b & c) | (b & d) | (c & d); k = 0x8F1BBCDCU; }
            else { f = b ^ c ^ d; k = 0xCA62C1D6U; }
            const std::uint32_t temp = std::rotl(a, 5) + f + e + k + w[i];
            e = d; d = c; c = std::rotl(b, 30); b = a; a = temp;
        }
        h[0] += a; h[1] += b; h[2] += c; h[3] += d; h[4] += e;
    }
    std::array<std::uint8_t, 20> out{};
    for (std::size_t i = 0; i < 5U; ++i) {
        out[i * 4U] = static_cast<std::uint8_t>((h[i] >> 24U) & 0xFFU);
        out[i * 4U + 1U] = static_cast<std::uint8_t>((h[i] >> 16U) & 0xFFU);
        out[i * 4U + 2U] = static_cast<std::uint8_t>((h[i] >> 8U) & 0xFFU);
        out[i * 4U + 3U] = static_cast<std::uint8_t>(h[i] & 0xFFU);
    }
    return out;
}

std::string base64Encode(std::span<const std::uint8_t> data) {
    static constexpr char kTab[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    std::string out;
    out.reserve(((data.size() + 2U) / 3U) * 4U);
    for (std::size_t i = 0; i < data.size(); i += 3U) {
        const std::uint32_t b0 = data[i];
        const std::uint32_t b1 = (i + 1U < data.size()) ? data[i + 1U] : 0U;
        const std::uint32_t b2 = (i + 2U < data.size()) ? data[i + 2U] : 0U;
        const std::uint32_t triple = (b0 << 16U) | (b1 << 8U) | b2;
        out.push_back(kTab[(triple >> 18U) & 0x3FU]);
        out.push_back(kTab[(triple >> 12U) & 0x3FU]);
        out.push_back((i + 1U < data.size()) ? kTab[(triple >> 6U) & 0x3FU] : '=');
        out.push_back((i + 2U < data.size()) ? kTab[triple & 0x3FU] : '=');
    }
    return out;
}

std::string wsAcceptKey(std::string_view clientKey) {
    const auto digest = sha1Digest(std::string(clientKey) + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11");
    return base64Encode(digest);
}

std::string encodeServerWsText(std::string_view payload) {
    std::string frame;
    frame.push_back(static_cast<char>(0x81U));
    if (payload.size() < 126U) {
        frame.push_back(static_cast<char>(payload.size()));
    } else {
        frame.push_back(static_cast<char>(126U));
        frame.push_back(static_cast<char>((payload.size() >> 8U) & 0xFFU));
        frame.push_back(static_cast<char>(payload.size() & 0xFFU));
    }
    frame.append(payload);
    return frame;
}

class InlineReceiver final : public Receiver {
public:
    void post(std::function<void()> fn) override { fn(); }
    std::thread::id callbackThread() const noexcept override { return std::this_thread::get_id(); }
};

} // namespace

template<> struct nodetool::documents::DocumentCodec<SampleDoc> {
    static constexpr DocumentKind kind = DocumentKind::Timeline;
    static Result<SampleDoc> decode(std::span<const std::byte> data) {
        return SampleDoc{std::string(reinterpret_cast<const char*>(data.data()), data.size())};
    }
    static Result<Bytes> encode(const SampleDoc& doc) {
        const auto view = std::as_bytes(std::span(doc.raw));
        return Bytes(std::vector<std::byte>(view.begin(), view.end()));
    }
};

namespace {

struct Answer {
    int status;
    std::string body;
};

Answer route(std::string_view method, std::string_view path, const Json& input) {
    if (path.starts_with("/api/documents/live/") && input.contains("scope")) {
        const auto& scope = input["scope"];
        bool valid = scope.is_object() && scope.contains("projects");
        if (valid) {
            const auto& projects = scope["projects"];
            if (projects.is_string()) {
                valid = (projects.get<std::string>() == "*");
            } else if (projects.is_array()) {
                for (const auto& item : projects) {
                    if (!item.is_string()) valid = false;
                }
            } else {
                valid = false;
            }
        }
        if (!valid) {
            return {400, R"({"code":"BAD_REQUEST","detail":"invalid scope.projects"})"};
        }
    }
    if (method == "GET" && path == "/trpc/timeline.get") {
        if (jsonString(input, "id") == "gone") {
            return {404,
                    R"({"error":{"message":"Timeline sequence not found","code":-32004,"data":{"code":"NOT_FOUND","httpStatus":404}}})"};
        }
        return {200,
                R"({"result":{"data":{"id":"t","projectId":"p","updatedAt":"2026-12-03T10:00:00.000Z","schemaVersion":2,"fps":30}}})"};
    }
    if (method == "POST" && path == "/trpc/timeline.create") {
        return {200,
                R"({"result":{"data":{"id":"new-t","projectId":"p","updatedAt":"2026-12-03T10:00:00.000Z","schemaVersion":1,"name":"Created"}}})"};
    }
    if (method == "POST" && path == "/trpc/timeline.delete") {
        return {200, R"({"result":{"data":{"deleted":true}}})"};
    }
    if (method == "POST" && path == "/trpc/workflows.autosave") {
        if (jsonString(input, "id") == "limited" && !input.value("force", false)) {
            return {200,
                    R"json({"result":{"data":{"version":null,"message":"Autosave skipped (rate limited)","skipped":true,"updated_at":"2026-12-03T10:00:00.000Z"}}})json"};
        }
        return {200,
                R"({"result":{"data":{"version":{"id":"v1","version":2,"workflow_id":"w","save_type":"autosave","created_at":null},"message":"Autosaved successfully","skipped":false,"updated_at":"2026-12-03T10:00:04.000Z","project_id":"p"}}})"};
    }
    if (method == "POST" && path == "/trpc/workflows.update") {
        return {200, R"({"result":{"data":{"id":"w","project_id":"p","updated_at":"2026-12-03T10:00:05.000Z"}}})"};
    }
    if (method == "POST" && path == "/trpc/timeline.update") {
        if (jsonString(input, "id") == "gone") {
            return {404,
                    R"({"error":{"message":"Timeline sequence not found","code":-32004,"data":{"code":"NOT_FOUND","httpStatus":404,"path":"timeline.update","apiCode":"NOT_FOUND","zodError":null}}})"};
        }
        if (jsonString(input, "id") == "extra") {
            return {400,
                    R"({"error":{"message":"The document has fields the schema does not declare: document.clips[0].extra. Nothing was saved.","code":-32600,"data":{"code":"BAD_REQUEST","httpStatus":400,"path":"timeline.update","apiCode":"UNKNOWN_FIELDS","zodError":null,"unknownFields":["document.clips[0].extra","document.tempo.swing"]}}})"};
        }
        if (jsonString(input, "baseUpdatedAt") == "stale") {
            return {409,
                    R"({"error":{"message":"Timeline has been modified since last load","code":-32009,"data":{"code":"CONFLICT","httpStatus":409,"path":"timeline.update","apiCode":"ALREADY_EXISTS","zodError":null,"currentUpdatedAt":"2026-12-03T10:00:02.000Z"}}})"};
        }
        if (jsonString(input, "mutationId") == kReplayed) {
            return {200,
                    R"({"result":{"data":{"id":"t","projectId":"p2","updatedAt":"2026-12-03T10:00:01.000Z","schemaVersion":3,"replayed":true}}})"};
        }
        return {200, R"({"result":{"data":{"id":"t","projectId":"p","updatedAt":"2026-12-03T10:00:03.000Z"}}})"};
    }
    if (method == "GET" && path == "/trpc/workflows.versions.list") {
        if (jsonString(input, "id") == "denied") {
            return {403,
                    R"({"error":{"message":"Forbidden","code":-32003,"data":{"code":"FORBIDDEN","httpStatus":403}}})"};
        }
        if (jsonString(input, "id") == "long") {
            // A history longer than one default page: the oldest version
            // comes back only when the caller lifts the limit.
            Json versions = Json::array();
            for (int i = 200; i > 100; --i) versions.push_back({{"id", "v" + std::to_string(i)}, {"version", i}});
            if (input.value("limit", 100) > 100) versions.push_back({{"id", "v1"}, {"version", 1}, {"name", "oldest"}});
            return {200, Json{{"result", {{"data", {{"versions", versions}}}}}}.dump()};
        }
        return {200,
                R"({"result":{"data":{"versions":[{"id":"v2","version":2,"name":"b"},{"id":"v1","version":1,"name":"a"}]}}})"};
    }
    if (method == "POST" && path == "/trpc/workflows.versions.create") {
        return {200, R"({"result":{"data":{"id":"v3","version":3,"name":"c"}}})"};
    }
    if (method == "POST" && path == "/trpc/workflows.versions.restore") {
        return {200, R"({"result":{"data":{"id":"w","updated_at":"2026-12-03T10:00:06.000Z","graph":{"nodes":[],"edges":[]}}}})"};
    }
    if (method == "POST" && path == "/trpc/workflows.versions.delete") {
        return {200, R"({"result":{"data":{"ok":true}}})"};
    }
    if (method == "GET" && path == "/api/documents/live/workflow/wf1/snapshot") {
        return {200, R"({"kind":"workflow","id":"wf1","projectId":"p1","document":{"graph":{"nodes":[],"edges":[]},"seed":9007199254740993,"a":1e-7},"revision":3,"updatedAt":"2026-12-26T10:00:03Z","schemaVersion":1,"history":{"canUndo":true,"canRedo":false,"undoLabel":"Add node","redoLabel":"","undoDepth":1,"redoDepth":0,"topUndoSeq":1,"topUndoMutationId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"},"cursor":{"epoch":"ep1","seq":7}})"};
    }
    if (method == "GET" && path == "/api/documents/live/workflow/wf1/deltas") {
        return {200, R"({"kind":"workflow","id":"wf1","currentRevision":4,"updatedAt":"2026-12-26T10:00:04Z","fullReloadRequired":false,"deltas":[{"baseRevision":3,"revision":4,"transitionType":"apply","mutationId":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","actorInstance":"inst1","delta":{"kind":"workflow","nodes":{"removed":[],"upserted":[]},"edges":{"removed":[],"upserted":[]},"links":{"removed":[],"upserted":[]},"meta":{"set":{"name":"After"},"unset":[]}}}],"history":{"canUndo":true,"canRedo":false,"undoLabel":"Rename","redoLabel":"","undoDepth":2,"redoDepth":0}})"};
    }
    if (method == "POST" && path == "/api/documents/live/workflow/wf1/op") {
        if (input.value("expectedRevision", -1) == 99) {
            return {409, R"({"code":"CONFLICT","detail":"stale rev","conflictCode":"revision_conflict","currentRevision":4,"currentUpdatedAt":"2026-12-26T10:00:04Z"})"};
        }
        return {200, R"({"kind":"workflow","id":"wf1","baseRevision":3,"revision":4,"updatedAt":"2026-12-26T10:00:04Z","delta":{"kind":"workflow"},"history":{"canUndo":true,"canRedo":false,"undoLabel":"Add","redoLabel":"","undoDepth":2,"redoDepth":0,"topUndoSeq":2},"idMap":{"node":"n1"},"replayed":false})"};
    }
    if (method == "POST" && path == "/api/documents/live/image_document/sk1/op") {
        return {200, R"({"kind":"image_document","id":"sk1","baseRevision":0,"revision":1,"updatedAt":"2026-12-26T10:00:01Z","history":{"canUndo":true,"canRedo":false,"undoLabel":"","redoLabel":"","undoDepth":1,"redoDepth":0},"replayed":false})"};
    }
    if (method == "POST" && path == "/api/documents/live/workflow/wf1/batch") {
        if (input.value("label", std::string{}) == "bad-batch") {
            return {400, R"({"code":"BAD_REQUEST","detail":"invalid op","failedIndex":1})"};
        }
        return {200, R"({"kind":"workflow","id":"wf1","baseRevision":4,"revision":5,"updatedAt":"2026-12-26T10:00:05Z","history":{"canUndo":true,"canRedo":false,"undoLabel":"Batch","redoLabel":"","undoDepth":3,"redoDepth":0},"replayed":false})"};
    }
    if (method == "POST" && path == "/api/documents/live/model3d/m1/patch") {
        if (!input.contains("fileBytesBase64") || !input["fileBytesBase64"].is_string()) {
            return {400, R"({"code":"BAD_REQUEST","detail":"missing fileBytesBase64"})"};
        }
        return {200, R"({"kind":"model3d","id":"m1","baseRevision":1,"revision":2,"updatedAt":"2026-12-26T10:00:02Z","history":{"canUndo":true,"canRedo":false,"undoLabel":"Patch","redoLabel":"","undoDepth":1,"redoDepth":0},"replayed":false})"};
    }
    if (method == "POST" && (path == "/api/documents/live/workflow/wf1/undo" || path == "/api/documents/live/workflow/wf1/redo")) {
        return {200, R"({"kind":"workflow","id":"wf1","baseRevision":5,"revision":6,"updatedAt":"2026-12-26T10:00:06Z","history":{"canUndo":false,"canRedo":true,"undoLabel":"","redoLabel":"Batch","undoDepth":0,"redoDepth":1},"replayed":false})"};
    }
    if (method == "POST" && path == "/api/documents/live/workflow/wf1/checkpoint") {
        return {200, R"({"kind":"workflow","id":"wf1","revision":6,"updatedAt":"2026-12-26T10:00:06Z","fileHash":"abcd","versionId":"v9"})"};
    }
    if (method == "POST" && path == "/api/documents/live/workflow/wf1/ui-hint") {
        return {200, R"({"ok":true})"};
    }
    return {404, "{}"};
}

// Thread-safe portable loopback HTTP/1.1 test server.
// Worker threads capture weak_ptr<State> (never raw `this`) per native/AGENTS.md rule 12;
// destructor stops accept loop and joins every thread before releasing State.
class RouterServer {
public:
    // Thread-safe shared state backing RouterServer and its accept/client worker threads.
    // Shared ownership is required because worker threads lock weak_ptr<State> before accessing
    // the listening socket, stop flag, or recorded request counters.
    struct State {
        State(std::string instanceSecret, bool closeAfterReadyFlag)
            : secret(std::move(instanceSecret)), closeAfterReady(closeAfterReadyFlag) {}

        const std::string secret;
        const bool closeAfterReady = false;
        tp::ScopedSocket listen;
        std::uint16_t port = 0;
        std::atomic<bool> stop{false};
        mutable std::mutex mutex;
        Json last = Json::object();        // guarded by mutex
        int posts = 0;                     // guarded by mutex
        int gets = 0;                      // guarded by mutex
        int sameConnProofPosts = 0;        // guarded by mutex
        int sameConnProofGets = 0;         // guarded by mutex
        int accepted = 0;                  // guarded by mutex
        bool sawAuthOnReady = false;       // guarded by mutex
        std::string lastPostAuth;          // guarded by mutex
        int wsConnections = 0;             // guarded by mutex
        std::vector<std::jthread> workers; // guarded by mutex

        static bool recvSome(tp::SocketHandle fd, std::string& buf, const std::atomic<bool>& stopFlag) {
            while (!stopFlag.load(std::memory_order_acquire)) {
                const int rc = tp::pollReadable(fd, 20);
                if (rc == 0) continue;
                if (rc < 0) return false;
                char tmp[8192];
                const auto n = tp::recvChunk(fd, tmp, sizeof(tmp));
                if (n <= 0) return false;
                buf.append(tmp, static_cast<std::size_t>(n));
                return true;
            }
            return false;
        }

        static void acceptLoop(std::weak_ptr<State> weakState) {
            for (;;) {
                auto state = weakState.lock();
                if (!state || state->stop.load(std::memory_order_acquire)) return;
                const int rc = tp::pollReadable(state->listen.get(), 20);
                if (rc <= 0) continue;
                tp::ScopedSocket client(::accept(state->listen.get(), nullptr, nullptr));
                if (!client.valid()) continue;
                tp::configureSocketNoSigpipe(client.get());
                std::lock_guard lock(state->mutex);
                if (state->stop.load(std::memory_order_acquire)) return;
                ++state->accepted;
                state->workers.emplace_back([weakState, fd = std::move(client)](std::stop_token) mutable {
                    if (auto live = weakState.lock()) {
                        live->handleClient(std::move(fd));
                    }
                });
            }
        }

        void handleClient(tp::ScopedSocket client) {
            std::string buffer;
            bool provedOnConnection = false;
            while (!stop.load(std::memory_order_acquire)) {
                auto end = buffer.find("\r\n\r\n");
                while (end == std::string::npos) {
                    if (!recvSome(client.get(), buffer, stop)) return;
                    end = buffer.find("\r\n\r\n");
                }
                const std::string head = buffer.substr(0, end);
                const std::size_t lineEnd = head.find("\r\n");
                const std::string requestLine = trimAscii(head.substr(0, lineEnd));
                const auto sp1 = requestLine.find(' ');
                const auto sp2 = sp1 == std::string::npos ? std::string::npos : requestLine.find(' ', sp1 + 1);
                const std::string method = sp1 == std::string::npos ? std::string{} : requestLine.substr(0, sp1);
                const std::string target = (sp1 == std::string::npos || sp2 == std::string::npos)
                                               ? std::string{}
                                               : requestLine.substr(sp1 + 1, sp2 - sp1 - 1);

                std::size_t contentLength = 0;
                std::string nonce;
                std::string authorization;
                std::string wsKey;
                if (lineEnd != std::string::npos) {
                    std::size_t pos = lineEnd + 2;
                    while (pos < head.size()) {
                        const auto next = head.find("\r\n", pos);
                        const std::string_view line = std::string_view(head).substr(
                            pos, next == std::string::npos ? std::string::npos : next - pos);
                        if (const auto colon = line.find(':'); colon != std::string_view::npos) {
                            const std::string name = toLowerAscii(trimAscii(line.substr(0, colon)));
                            const std::string val = trimAscii(line.substr(colon + 1));
                            if (name == "content-length") {
                                std::size_t parsed = 0;
                                const auto res = std::from_chars(val.data(), val.data() + val.size(), parsed);
                                if (res.ec == std::errc{}) contentLength = parsed;
                            } else if (name == "x-nodetool-instance-nonce") {
                                nonce = val;
                            } else if (name == "authorization") {
                                authorization = val;
                            } else if (name == "sec-websocket-key") {
                                wsKey = val;
                            }
                        }
                        if (next == std::string::npos) break;
                        pos = next + 2;
                    }
                }

                while (buffer.size() < end + 4 + contentLength) {
                    if (!recvSome(client.get(), buffer, stop)) return;
                }
                const std::string body = buffer.substr(end + 4, contentLength);
                buffer.erase(0, end + 4 + contentLength);

                const std::string path = pathOfTarget(target);
                if (!wsKey.empty() && path == "/ws") {
                    const std::string upgrade =
                        "HTTP/1.1 101 Switching Protocols\r\n"
                        "Upgrade: websocket\r\n"
                        "Connection: Upgrade\r\n"
                        "Sec-WebSocket-Accept: " +
                        wsAcceptKey(wsKey) + "\r\n\r\n";
                    if (!tp::sendAll(client.get(), upgrade)) return;
                    int connIdx = 0;
                    {
                        std::lock_guard lock(mutex);
                        connIdx = ++wsConnections;
                    }
                    // Consume client's initial set_mode frame bytes (best-effort short read).
                    (void)recvSome(client.get(), buffer, stop);
                    // Acknowledge set_mode text so ResourceChangeFeed emits initial Resync.
                    (void)tp::sendAll(client.get(), encodeServerWsText(R"({"message":"Mode set to text"})"));
                    if (connIdx == 1) {
                        // Send timeline updated for t1 (matches), t2 (filtered out), and workflow (filtered out).
                        (void)tp::sendAll(
                            client.get(),
                            encodeServerWsText(
                                R"({"type":"resource_change","resource_type":"timelinesequence","event":"updated",)"
                                R"("resource":{"id":"t1","project_id":"p1","updated_at":"2026-12-04T10:00:00Z"},)"
                                R"("schema_version":4,"writer_instance":"remote-editor","ops":[{"op":"add"}]})"));
                        (void)tp::sendAll(
                            client.get(),
                            encodeServerWsText(
                                R"({"type":"resource_change","resource_type":"timelinesequence","event":"updated",)"
                                R"("resource":{"id":"t1","project_id":"foreign-proj","updated_at":"2026-12-04T10:00:00Z"}})"));
                        (void)tp::sendAll(
                            client.get(),
                            encodeServerWsText(
                                R"({"type":"resource_change","resource_type":"timelinesequence","event":"updated",)"
                                R"("resource":{"id":"t1","updated_at":"2026-12-04T10:00:00Z"}})"));
                        (void)tp::sendAll(
                            client.get(),
                            encodeServerWsText(
                                R"({"type":"resource_change","resource_type":"timelinesequence","event":"updated",)"
                                R"("resource":{"id":"t2","project_id":"p1","updated_at":"2026-12-04T10:00:01Z"}})"));
                        (void)tp::sendAll(
                            client.get(),
                            encodeServerWsText(
                                R"({"type":"resource_change","resource_type":"workflow","event":"created",)"
                                R"("resource":{"id":"w1","project_id":"p1","updated_at":"2026-12-04T10:00:02Z"}})"));
                        (void)tp::sendAll(
                            client.get(),
                            encodeServerWsText(
                                R"({"type":"resource_change","resource_type":"jsscript","event":"created",)"
                                R"("resource":{"id":"j1","project_id":"p1","updated_at":"2026-12-04T10:00:03Z"}})"));
                        (void)tp::sendAll(
                            client.get(),
                            encodeServerWsText(
                                R"({"type":"resource_change","resource_type":"application","event":"updated",)"
                                R"("resource":{"id":"a1","project_id":"p1","updated_at":"2026-12-04T10:00:04Z"}})"));
                        (void)tp::sendAll(
                            client.get(),
                            encodeServerWsText(R"({"type":"resource_resync"})"));
                        (void)tp::sendAll(
                            client.get(),
                            encodeServerWsText(
                                R"({"type":"resource_change","resource_type":"timelinesequence","event":"deleted",)"
                                R"("resource":{"id":"t1","project_id":"p1"}})"));
                        (void)tp::sendAll(
                            client.get(),
                            encodeServerWsText(
                                R"({"type":"resource_change","resource_type":"timelinesequence","event":"updated",)"
                                R"("resource":{"id":"t1","project_id":"p2","updated_at":"2026-12-04T10:00:05Z"}})"));
                    }
                    while (!stop.load(std::memory_order_acquire)) {
                        if (tp::pollReadable(client.get(), 20) > 0) {
                            char tmp[64];
                            if (tp::recvChunk(client.get(), tmp, sizeof(tmp)) <= 0) return;
                        }
                    }
                    return;
                }
                if (method == "GET" && path == "/ready") {
                    if (!authorization.empty()) {
                        std::lock_guard lock(mutex);
                        sawAuthOnReady = true;
                    }
                    std::string extra;
                    if (!secret.empty() && !nonce.empty()) {
                        const std::string proof = nodetool::session::hmacSha256Hex(secret, nonce);
                        extra = "x-nodetool-instance-proof: " + proof + "\r\n";
                        provedOnConnection = true;
                    }
                    const std::string payload = R"({"status":"ok"})";
                    const std::string resp =
                        "HTTP/1.1 200 OK\r\nConnection: keep-alive\r\nContent-Type: application/json\r\n" + extra +
                        "Content-Length: " + std::to_string(payload.size()) + "\r\n\r\n" + payload;
                    if (!tp::sendAll(client.get(), resp)) return;
                    if (closeAfterReady) {
                        client.reset();
                        return;
                    }
                    continue;
                }

                Json input = Json::object();
                if (method == "POST") {
                    const Json parsed = Json::parse(body, nullptr, false);
                    if (!parsed.is_discarded() && parsed.is_object()) input = parsed;
                    std::lock_guard lock(mutex);
                    last = input;
                    lastPostAuth = authorization;
                    ++posts;
                    if (provedOnConnection) ++sameConnProofPosts;
                } else {
                    const std::string rawInput = queryParam(target, "input");
                    const Json parsed = Json::parse(rawInput, nullptr, false);
                    if (!parsed.is_discarded() && parsed.is_object()) input = parsed;
                    const std::string rawScope = queryParam(target, "scope");
                    if (!rawScope.empty()) {
                        const Json parsedScope = Json::parse(rawScope, nullptr, false);
                        if (!parsedScope.is_discarded() && parsedScope.is_object()) input["scope"] = parsedScope;
                    }
                    std::lock_guard lock(mutex);
                    last = input;
                    ++gets;
                    if (provedOnConnection) ++sameConnProofGets;
                }
                const Answer answer = route(method, path, input);
                const std::string resp =
                    "HTTP/1.1 " + std::to_string(answer.status) +
                    " Answer\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: " +
                    std::to_string(answer.body.size()) + "\r\n\r\n" + answer.body;
                (void)tp::sendAll(client.get(), resp);
                return;
            }
        }
    };

    explicit RouterServer(std::string instanceSecret = {}, bool closeAfterReady = false)
        : m_state(std::make_shared<State>(std::move(instanceSecret), closeAfterReady)) {
        m_state->listen = tp::ScopedSocket(::socket(AF_INET, SOCK_STREAM, 0));
        if (!m_state->listen.valid()) throw std::runtime_error("LOOPBACK_UNAVAILABLE");
        int one = 1;
        (void)::setsockopt(m_state->listen.get(), SOL_SOCKET, SO_REUSEADDR,
                           reinterpret_cast<const char*>(&one), sizeof(one));
        sockaddr_in addr{};
        addr.sin_family = AF_INET;
        addr.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        if (::bind(m_state->listen.get(), reinterpret_cast<sockaddr*>(&addr), sizeof(addr)) != 0 ||
            ::listen(m_state->listen.get(), 32) != 0) {
            throw std::runtime_error("LOOPBACK_UNAVAILABLE");
        }
        socklen_t len = sizeof(addr);
        if (::getsockname(m_state->listen.get(), reinterpret_cast<sockaddr*>(&addr), &len) != 0) {
            throw std::runtime_error("LOOPBACK_UNAVAILABLE");
        }
        m_state->port = ntohs(addr.sin_port);
        std::weak_ptr<State> weakState = m_state;
        m_accept = std::jthread([weakState](std::stop_token) { State::acceptLoop(weakState); });
    }

    RouterServer(const RouterServer&) = delete;
    RouterServer& operator=(const RouterServer&) = delete;

    ~RouterServer() {
        m_state->stop.store(true, std::memory_order_release);
        if (m_accept.joinable()) m_accept.join();
        m_state->listen.reset();
        std::vector<std::jthread> workers;
        {
            std::lock_guard lock(m_state->mutex);
            workers.swap(m_state->workers);
        }
        for (auto& w : workers) {
            if (w.joinable()) w.join();
        }
    }

    std::string base() const { return "http://127.0.0.1:" + std::to_string(m_state->port); }

    Json last() const {
        std::lock_guard lock(m_state->mutex);
        return m_state->last;
    }

    int postCount() const {
        std::lock_guard lock(m_state->mutex);
        return m_state->posts;
    }

    int getCount() const {
        std::lock_guard lock(m_state->mutex);
        return m_state->gets;
    }

    int sameConnProofPosts() const {
        std::lock_guard lock(m_state->mutex);
        return m_state->sameConnProofPosts;
    }

    int sameConnProofGets() const {
        std::lock_guard lock(m_state->mutex);
        return m_state->sameConnProofGets;
    }

    int acceptedCount() const {
        std::lock_guard lock(m_state->mutex);
        return m_state->accepted;
    }

    bool sawAuthOnReady() const {
        std::lock_guard lock(m_state->mutex);
        return m_state->sawAuthOnReady;
    }

    std::string lastPostAuth() const {
        std::lock_guard lock(m_state->mutex);
        return m_state->lastPostAuth;
    }

    int wsConnections() const {
        std::lock_guard lock(m_state->mutex);
        return m_state->wsConnections;
    }

private:
    // Shared weakly with accept and per-connection worker threads.
    std::shared_ptr<State> m_state;
    std::jthread m_accept;
};

// Socket-free scripted Transport for protocol unit test.
class ScriptedTransport final : public server::Transport {
public:
    void send(server::Request request, server::Sink, server::Reply reply, std::stop_token) override {
        {
            std::lock_guard lock(m_mutex);
            m_last = request;
        }
        reply(server::Response{
            200,
            {{"content-type", "application/json"}},
            R"({"result":{"data":{"id":"t","projectId":"p","updatedAt":"2026-12-03T10:00:05.000Z","schemaVersion":4,"extension":{"z":9007199254740993,"a":1e-7}}}})",
            true});
    }
    ShutdownStatus shutdown(std::chrono::steady_clock::time_point) override { return ShutdownStatus::Complete; }
    void watchSession(std::function<bool()>, std::function<void()>) override {}
    server::Request last() const {
        std::lock_guard lock(m_mutex);
        return m_last;
    }

private:
    mutable std::mutex m_mutex;
    server::Request m_last;
};

void run(const std::string& name) {
    if (name == "transport") {
        auto transport = std::make_unique<ScriptedTransport>();
        auto* raw = transport.get();
        server::ServerOptions options;
        options.baseUrl = "https://api.example.test";
        options.accountKey = "acct-1";
        options.authorizer = [](std::stop_token) -> Result<server::Authorization> {
            return server::Authorization{"tok-123", [] { return false; }};
        };
        options.transport = std::move(transport);
        DocumentGrants grants;
        grants.readDocuments = grants.writeDocuments = {DocumentKind::Timeline};
        auto opened = server::open(std::move(options), grants);
        CHECK(opened);
        auto docs = std::move(opened).value();
        auto loaded = docs->load(DocumentKind::Timeline, "t").wait();
        CHECK(loaded && loaded.value().revision.updatedAt == "2026-12-03T10:00:05.000Z" &&
              loaded.value().revision.schemaVersion == 4);
        CHECK(raw->last().headers.at("authorization") == "Bearer tok-123");
        constexpr std::string_view extension = R"("extension":{"z":9007199254740993,"a":1e-7})";
        CHECK(textOf(loaded.value().body).find(extension) != std::string::npos);
        auto saved = docs->save({DocumentKind::Timeline, "t", std::string(kMutation), loaded.value().revision,
                                 jsonBytes(R"({"document":{"extension":{"z":9007199254740993,"a":1e-7}}})"), {}}).wait();
        CHECK(saved && raw->last().body.find(extension) != std::string::npos);
        auto invalid = docs->save({DocumentKind::Timeline, "t", std::string(kReplayed), loaded.value().revision,
                                   jsonBytes(R"({"document":{"seed":18446744073709551616}})"), {}}).wait();
        CHECK(!invalid && invalid.error().code == Errc::Invalid);
        CHECK(docs->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1)) == ShutdownStatus::Complete);
        return;
    }

    if (name == "transport-reentrant") {
        // E-10 / N-14: reply invoked after shutdown must NOT hold m_state->mutex (no re-entrant deadlock).
        auto transport = server::makeTransport(1);
        CHECK(transport->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1)) ==
              ShutdownStatus::Complete);
        bool reentered = false;
        transport->send(
            server::Request{"http://127.0.0.1:1/trpc/timeline.get", {}, Priority::Interactive, false, false, {}, {}},
            [&](Result<server::Response> res) {
                CHECK(!res && res.error().code == Errc::Cancelled);
                // Re-entering transport->watchSession acquires m_state->mutex; deadlocks if held during reply.
                transport->watchSession([] { return false; }, {});
                reentered = true;
            },
            {});
        CHECK(reentered);
        return;
    }

    if (name == "transport-watcher") {
        // E-11 / N-15 Subcase A: calling shutdown() from expired() on the watcher thread must not self-join deadlock.
        {
            std::shared_ptr<server::Transport> transport = server::makeTransport(1);
            std::mutex m;
            std::condition_variable cv;
            bool finished = false;
            ShutdownStatus selfStatus = ShutdownStatus::TimedOut;
            std::weak_ptr<server::Transport> weak = transport;
            transport->watchSession(
                [] { return true; },
                [weak, &m, &cv, &finished, &selfStatus] {
                    if (auto live = weak.lock()) {
                        selfStatus = live->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2));
                    }
                    {
                        std::lock_guard lock(m);
                        finished = true;
                    }
                    cv.notify_all();
                });
            {
                std::unique_lock lock(m);
                CHECK(cv.wait_for(lock, std::chrono::seconds(2), [&] { return finished; }));
            }
            CHECK(selfStatus == ShutdownStatus::Complete);
            CHECK(transport->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) ==
                  ShutdownStatus::Complete);
        }
        // E-11 / N-15 Subcase B: blocked signedOut callback must not push shutdown() past deadline.
        {
            struct Latch {
                std::mutex m;
                std::condition_variable cv;
                bool entered = false;
                bool release = false;
            };
            auto latch = std::make_shared<Latch>();
            auto transport = server::makeTransport(1);
            transport->watchSession(
                [latch] {
                    std::unique_lock lock(latch->m);
                    latch->entered = true;
                    latch->cv.notify_all();
                    latch->cv.wait(lock, [&] { return latch->release; });
                    return false;
                },
                {});
            {
                std::unique_lock lock(latch->m);
                CHECK(latch->cv.wait_for(lock, std::chrono::seconds(2), [&] { return latch->entered; }));
            }
            // Fallback releaser ensures even a buggy unconditional join eventually exits cleanly in red runs.
            std::jthread fallback([latch](std::stop_token) {
                std::unique_lock lock(latch->m);
                if (!latch->cv.wait_for(lock, std::chrono::milliseconds(600), [&] { return latch->release; })) {
                    latch->release = true;
                    latch->cv.notify_all();
                }
            });
            const auto start = std::chrono::steady_clock::now();
            const auto status = transport->shutdown(start + std::chrono::milliseconds(80));
            const auto elapsedMs =
                std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - start).count();
            {
                std::lock_guard lock(latch->m);
                latch->release = true;
            }
            latch->cv.notify_all();
            CHECK(status == ShutdownStatus::TimedOut);
            CHECK(elapsedMs < 400);
            CHECK(transport->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) ==
                  ShutdownStatus::Complete);
        }
        return;
    }

    if (name == "drop") {
        // Dropping a pending load stops its StopLink while the auth waiter callback destroys that
        // link: the forwarded stop must not run on a freed stop state. The authorizer parks until
        // the last waiter drops, so each drop provably reaches a parked waiter.
        // What this proves: the stop reaches the parked waiter and nothing crashes under the
        // sanitizers. Timing decides whether the link is destroyed inside the forwarded stop, so
        // tst_core stop-link and stop-link-threads cover that order deterministically.
        auto waitFor = [](auto predicate) {
            const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(5);
            while (!predicate()) {
                if (std::chrono::steady_clock::now() > deadline) return false;
                std::this_thread::sleep_for(std::chrono::milliseconds(1));
            }
            return true;
        };
        RouterServer router(std::string(kSecret), false);
        std::atomic<int> entered{0};
        std::atomic<int> cancelled{0};
        std::atomic<bool> parkAuth{true};
        server::ServerOptions options;
        options.baseUrl = router.base();
        options.accountKey = "acct-1";
        options.authorizer = [&](std::stop_token stop) -> Result<server::Authorization> {
            ++entered;
            while (parkAuth.load() && !stop.stop_requested()) std::this_thread::sleep_for(std::chrono::microseconds(50));
            if (stop.stop_requested()) {
                ++cancelled;
                return Error{Errc::Cancelled, "cancelled", {}};
            }
            return server::Authorization{"tok-docs", [] { return false; }};
        };
        DocumentGrants grants;
        grants.ownerId = "u1";
        grants.readDocuments = grants.writeDocuments = {DocumentKind::Timeline};
        auto opened = server::open(std::move(options), grants);
        CHECK(opened);
        auto docs = std::move(opened).value();
        for (int i = 0; i < 50; ++i) {
            const int before = cancelled.load();
            {
                auto dropped = docs->load(DocumentKind::Timeline, "t");
                CHECK(waitFor([&] { return entered.load() > i; }));
            }
            CHECK(waitFor([&] { return cancelled.load() > before; }));
        }
        parkAuth = false;
        auto loaded = docs->load(DocumentKind::Timeline, "t").wait();
        CHECK(loaded && loaded.value().revision.updatedAt == "2026-12-03T10:00:00.000Z");
        CHECK(docs->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
        return;
    }

    if (name == "app-kinds") {
        // Requests: a JS script goes to the jsScripts router and a mini app to applications.
        struct Sample {
            DocumentKind kind;
            std::string router;
        };
        for (const auto& sample : {Sample{DocumentKind::JsScript, "jsScripts"},
                                   Sample{DocumentKind::Application, "applications"}}) {
            auto transport = std::make_unique<ScriptedTransport>();
            auto* raw = transport.get();
            server::ServerOptions options;
            options.baseUrl = "https://api.example.test";
            options.accountKey = "acct-1";
            options.authorizer = [](std::stop_token) -> Result<server::Authorization> {
                return server::Authorization{"tok-123", [] { return false; }};
            };
            options.transport = std::move(transport);
            DocumentGrants grants;
            grants.readDocuments = grants.writeDocuments = {sample.kind};
            auto opened = server::open(std::move(options), grants);
            CHECK(opened);
            auto docs = std::move(opened).value();
            const std::string prefix = "/trpc/" + sample.router;

            auto loaded = docs->load(sample.kind, "t").wait();
            CHECK(loaded && loaded.value().kind == sample.kind &&
                  loaded.value().revision.updatedAt == "2026-12-03T10:00:05.000Z");
            CHECK(!raw->last().post && raw->last().url.find(prefix + ".get?") != std::string::npos);

            auto created = docs->create(sample.kind, jsonBytes(R"({"name":"Created"})")).wait();
            CHECK(created && created.value().kind == sample.kind && created.value().id == "t");
            CHECK(raw->last().post && raw->last().url.ends_with(prefix + ".create"));
            CHECK(Json::parse(raw->last().body).value("name", "") == "Created");

            auto saved = docs->save({sample.kind, "t", std::string(kMutation), {"r0", 0},
                                     jsonBytes(R"({"name":"Renamed"})"), {}})
                             .wait();
            CHECK(saved && saved.value().revision.updatedAt == "2026-12-03T10:00:05.000Z" &&
                  saved.value().projectId == "p");
            CHECK(raw->last().post && raw->last().url.ends_with(prefix + ".update"));
            const Json sent = Json::parse(raw->last().body);
            CHECK(jsonString(sent, "id") == "t" && jsonString(sent, "name") == "Renamed");
            CHECK(jsonString(sent, "baseUpdatedAt") == "r0" && jsonString(sent, "mutationId") == kMutation);
            CHECK(jsonString(sent, "editingInstance") == docs->instanceId());
            CHECK(!sent.contains("expected_updated_at") && !sent.contains("kind"));

            CHECK(docs->remove(sample.kind, "t").wait().has_value());
            CHECK(raw->last().post && raw->last().url.ends_with(prefix + ".delete"));
            CHECK(jsonString(Json::parse(raw->last().body), "id") == "t");

            const auto other = sample.kind == DocumentKind::JsScript ? DocumentKind::Application : DocumentKind::JsScript;
            auto denied = docs->load(other, "t").wait();
            CHECK(!denied && denied.error().code == Errc::NotGranted);
            CHECK(docs->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(1)) ==
                  ShutdownStatus::Complete);
        }

        // Change events: `jsscript` and `application` frames of /ws reach the watcher of their kind only.
        struct Watched {
            DocumentKind kind;
            std::string id;
            ChangeEvent event;
            std::string updatedAt;
        };
        for (const auto& watched :
             {Watched{DocumentKind::JsScript, "j1", ChangeEvent::Created, "2026-12-04T10:00:03Z"},
              Watched{DocumentKind::Application, "a1", ChangeEvent::Updated, "2026-12-04T10:00:04Z"}}) {
            RouterServer router{std::string(kSecret), /*closeAfterReady=*/false};
            server::ServerOptions options;
            options.baseUrl = router.base();
            DocumentGrants grants;
            grants.ownerId = "u1";
            grants.projectId = "p1";
            grants.readDocuments = {watched.kind};
            auto opened = server::open(std::move(options), grants);
            CHECK(opened);
            auto docs = std::move(opened).value();
            auto rx = std::make_shared<InlineReceiver>();
            std::mutex evMutex;
            std::condition_variable evCv;
            std::vector<DocumentEvent> events;
            auto sub = docs->watch(watched.kind, {}, rx, [&](const DocumentEvent& ev) {
                std::lock_guard lock(evMutex);
                events.push_back(ev);
                evCv.notify_all();
            });
            {
                std::unique_lock lock(evMutex);
                CHECK(evCv.wait_for(lock, std::chrono::seconds(5), [&] { return events.size() >= 3; }));
                CHECK(events[0].kind == watched.kind && events[0].event == ChangeEvent::Resync);
                CHECK(events[1].kind == watched.kind && events[1].id == watched.id);
                CHECK(events[1].event == watched.event && events[1].revision.updatedAt == watched.updatedAt);
                CHECK(events[2].kind == watched.kind && events[2].event == ChangeEvent::Resync && events[2].id.empty());
            }
            std::this_thread::sleep_for(std::chrono::milliseconds(40));
            {
                std::lock_guard lock(evMutex);
                CHECK(events.size() == 3);
            }
            sub = {};
            CHECK(docs->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) ==
                  ShutdownStatus::Complete);
        }
        return;
    }

    const bool useIdentity =
        (name == "identity" || name == "identity-wrong" || name == "identity-close");
    RouterServer router(name == "identity-wrong" ? std::string("wrong-secret") : std::string(kSecret),
                        /*closeAfterReady=*/name == "identity-close");
    server::ServerOptions options;
    options.baseUrl = router.base();
    if (useIdentity) {
        options.expectedInstance = std::string(kSecret);
        options.token = "secret-bearer-token";
    }
    DocumentGrants grants;
    grants.ownerId = "u1";
    grants.readDocuments = grants.writeDocuments = {DocumentKind::Timeline};
    if (name == "autosave" || name == "versions") grants.writeDocuments.push_back(DocumentKind::Workflow);
    if (name == "live-ops") {
        grants.readDocuments.push_back(DocumentKind::Workflow);
        grants.readDocuments.push_back(DocumentKind::ImageDocument);
        grants.writeDocuments.push_back(DocumentKind::Workflow);
        grants.writeDocuments.push_back(DocumentKind::ImageDocument);
        grants.readLiveDocuments.push_back("model3d");
        grants.writeLiveDocuments.push_back("model3d");
    }
    auto opened = server::open(std::move(options), grants);
    CHECK(opened);
    auto docs = std::move(opened).value();
    CHECK(docs->backend() == "server");
    CHECK(docs->instanceId().size() == 32);

    auto save = [&](std::string id, std::string_view mutation, std::string base) {
        return docs
            ->save({DocumentKind::Timeline, std::move(id), std::string(mutation), {std::move(base), 0},
                    jsonBytes(R"({"document":{"tracks":[],"clips":[],"markers":[]},"fps":30})"), {}})
            .wait();
    };

    if (name == "autosave") {
        const auto workflowSave = [&](std::string id, SaveOptions options) {
            SaveRequest request{DocumentKind::Workflow, std::move(id), std::string(kMutation), {"r0", 0},
                                jsonBytes(R"({"graph":{"nodes":[],"edges":[]},"name":"W","description":"d","tags":["x"]})"), {}};
            request.options = std::move(options);
            return docs->save(std::move(request)).wait();
        };
        // A manual save stays on workflows.update with the whole body.
        auto manual = workflowSave("w", {});
        CHECK(manual && manual.value().revision.updatedAt == "2026-12-03T10:00:05.000Z");
        CHECK(router.last().contains("tags") && !router.last().contains("save_type"));
        // An autosave sends the strict autosave input.
        auto saved = workflowSave("w", {"autosave", false, "Before run", 5});
        CHECK(saved && saved.value().revision.updatedAt == "2026-12-03T10:00:04.000Z" && saved.value().projectId == "p");
        const auto sent = router.last();
        CHECK(jsonString(sent, "save_type") == "autosave" && jsonString(sent, "description") == "Before run");
        CHECK(jsonString(sent, "expected_updated_at") == "r0" && jsonString(sent, "mutation_id") == kMutation);
        CHECK(sent.contains("graph") && jsonString(sent, "name") == "W" && !sent.contains("tags") && !sent.contains("force"));
        // The rate limit maps to Busy with the retry-after.
        auto limited = workflowSave("limited", {"autosave", false, {}, 5});
        CHECK(!limited && limited.error().code == Errc::Busy && limited.error().retryable &&
              limited.error().retryAfterMs == 30000);
        auto forced = workflowSave("limited", {"autosave", true, {}, 5});
        CHECK(forced && router.last().value("force", false));
        auto checkpoint = workflowSave("w", {"checkpoint", false, {}, 5});
        CHECK(checkpoint && jsonString(router.last(), "save_type") == "checkpoint");
        auto invalid = workflowSave("w", {"weekly", false, {}, 5});
        CHECK(!invalid && invalid.error().code == Errc::Invalid);
    } else if (name == "conflict") {
        auto result = save("t", kMutation, "stale");
        CHECK(!result);
        CHECK(result.error().code == Errc::Conflict);
        CHECK(result.error().subject == "2026-12-03T10:00:02.000Z");
    } else if (name == "notfound") {
        auto result = save("gone", kMutation, "r0");
        CHECK(!result && result.error().code == Errc::NotFound);
    } else if (name == "unknownfields") {
        auto result = save("extra", kMutation, "r0");
        CHECK(!result && result.error().code == Errc::Invalid);
        CHECK(result.error().subject == "document.clips[0].extra,document.tempo.swing");
        CHECK((result.error().unknownFields ==
               std::vector<std::string>{"document.clips[0].extra", "document.tempo.swing"}));
    } else if (name == "forward-compat") {
        // Remote saves must not run strict client-side schema preflight: forward-compatible extra
        // fields reach the remote server so the server stays authoritative.
        auto result =
            docs->save({DocumentKind::Timeline, "t", std::string(kMutation), {"r0", 0},
                        jsonBytes(R"({"document":{"tracks":[],"clips":[],"markers":[],"extraFutureField":1}})"), {}})
                .wait();
        CHECK(result && result.value().revision.updatedAt == "2026-12-03T10:00:03.000Z");
        CHECK(router.postCount() == 1);
        const auto sent = router.last();
        CHECK(sent.contains("document") && sent["document"].is_object() &&
              sent["document"].contains("extraFutureField") && sent["document"]["extraFutureField"].get<int>() == 1);
    } else if (name == "replayed") {
        auto result = save("t", kReplayed, "r0");
        CHECK(result);
        CHECK(result.value().replayed);
        CHECK(result.value().revision.updatedAt == "2026-12-03T10:00:01.000Z" &&
              result.value().revision.schemaVersion == 3);
        CHECK(result.value().projectId == "p2");
    } else if (name == "wire") {
        auto result = save("t", kMutation, "r0");
        CHECK(result && !result.value().replayed);
        const auto sent = router.last();
        CHECK(jsonString(sent, "id") == "t");
        CHECK(jsonString(sent, "mutationId") == kMutation);
        CHECK(jsonString(sent, "baseUpdatedAt") == "r0");
        CHECK(jsonString(sent, "editingInstance") == docs->instanceId());
        CHECK(sent.contains("fps") && sent["fps"].get<int>() == 30 && sent.contains("document") &&
              sent["document"].is_object());
    } else if (name == "versions") {
        const auto versions = [&](VersionCall call, std::string_view input) {
            return docs->workflowVersions(call, jsonBytes(std::string(input).c_str())).wait();
        };
        auto listed = versions(VersionCall::List, R"({"id":"w"})");
        CHECK(listed && Json::parse(textOf(listed.value()))["versions"].size() == 2);
        auto byId = versions(VersionCall::Get, R"({"id":"w","version_id":"v1"})");
        CHECK(byId && Json::parse(textOf(byId.value()))["name"] == "a");
        auto byNumber = versions(VersionCall::Get, R"({"id":"w","version":2})");
        CHECK(byNumber && Json::parse(textOf(byNumber.value()))["id"] == "v2");
        auto missing = versions(VersionCall::Get, R"({"id":"w","version":9})");
        CHECK(!missing && missing.error().code == Errc::NotFound);
        auto oldById = versions(VersionCall::Get, R"({"id":"long","version_id":"v1"})");
        CHECK(oldById && Json::parse(textOf(oldById.value()))["name"] == "oldest");
        auto oldByNumber = versions(VersionCall::Get, R"({"id":"long","version":1})");
        CHECK(oldByNumber && Json::parse(textOf(oldByNumber.value()))["id"] == "v1");
        auto longMissing = versions(VersionCall::Get, R"({"id":"long","version":0})");
        CHECK(!longMissing && longMissing.error().code == Errc::NotFound);
        auto denied = versions(VersionCall::List, R"({"id":"denied"})");
        CHECK(!denied && denied.error().code == Errc::NotGranted);
        auto created = versions(VersionCall::Create, R"({"id":"w","name":"c"})");
        CHECK(created && Json::parse(textOf(created.value()))["version"] == 3);
        CHECK(jsonString(router.last(), "name") == "c");
        auto restored = versions(VersionCall::Restore, R"({"id":"w","version":1})");
        CHECK(restored && Json::parse(textOf(restored.value()))["updated_at"] == "2026-12-03T10:00:06.000Z");
        CHECK(router.last().value("version", 0) == 1);
        auto deleted = versions(VersionCall::Delete, R"({"id":"w","version_id":"v1"})");
        CHECK(deleted && Json::parse(textOf(deleted.value()))["ok"] == true);
        CHECK(jsonString(router.last(), "version_id") == "v1");
    } else if (name == "crud") {
        auto loaded = docs->load(DocumentKind::Timeline, "t").wait();
        CHECK(loaded && loaded.value().revision.updatedAt == "2026-12-03T10:00:00.000Z" &&
              loaded.value().revision.schemaVersion == 2);
        CHECK(textOf(loaded.value().body).find("\"fps\":30") != std::string::npos);
        auto missing = docs->load(DocumentKind::Timeline, "gone").wait();
        CHECK(!missing && missing.error().code == Errc::NotFound);
        auto created = docs->create(DocumentKind::Timeline, jsonBytes(R"({"name":"Created"})")).wait();
        CHECK(created && created.value().id == "new-t");
        auto removed = docs->remove(DocumentKind::Timeline, "new-t").wait();
        CHECK(removed.has_value());
    } else if (name == "codec") {
        auto loaded = docs->loadAs<SampleDoc>("t").wait();
        CHECK(loaded && loaded.value().revision.updatedAt == "2026-12-03T10:00:00.000Z");
        auto saved =
            docs->saveAs<SampleDoc>("t", std::string(kMutation), loaded.value().revision, SampleDoc{R"({"fps":60})"})
                .wait();
        CHECK(saved && saved.value().revision.updatedAt == "2026-12-03T10:00:03.000Z");
    } else if (name == "grants") {
        docs->setProject("proj-1");
        CHECK(docs->grants().projectId == "proj-1");
        auto deniedLoad = docs->load(DocumentKind::Workflow, "w1").wait();
        CHECK(!deniedLoad && deniedLoad.error().code == Errc::NotGranted);
        auto deniedSave =
            docs->save({DocumentKind::Workflow, "w1", std::string(kMutation), {"r0", 0}, jsonBytes("{}"), {}}).wait();
        CHECK(!deniedSave && deniedSave.error().code == Errc::NotGranted);

        // E-13: write-only grant must permit load() just like LocalDocuments does.
        server::ServerOptions woOpts;
        woOpts.baseUrl = router.base();
        DocumentGrants woGrants;
        woGrants.ownerId = "u1";
        woGrants.readDocuments = {};
        woGrants.writeDocuments = {DocumentKind::Timeline};
        auto woOpened = server::open(std::move(woOpts), woGrants);
        CHECK(woOpened);
        auto woDocs = std::move(woOpened).value();
        auto woLoaded = woDocs->load(DocumentKind::Timeline, "t").wait();
        CHECK(woLoaded.has_value());
        auto woDenied = woDocs->load(DocumentKind::Workflow, "w1").wait();
        CHECK(!woDenied && woDenied.error().code == Errc::NotGranted);
        CHECK(woDocs->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
    } else if (name == "identity") {
        // RFC 4231 Test Case 2: HMAC-SHA256("Jefe", "what do ya want for nothing?")
        CHECK(nodetool::session::hmacSha256Hex("Jefe", "what do ya want for nothing?") ==
              "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843");
        auto result = save("t", kMutation, "r0");
        CHECK(result && result.value().revision.updatedAt == "2026-12-03T10:00:03.000Z");
        CHECK(router.postCount() == 1);
        CHECK(router.sameConnProofPosts() == 1);
        // E-4: bearer token must NOT be sent on /ready, and MUST be sent on POST after proof.
        CHECK(!router.sawAuthOnReady());
        CHECK(router.lastPostAuth() == "Bearer secret-bearer-token");
        // E-14: load() also verifies instance identity on the same keep-alive connection.
        auto loaded = docs->load(DocumentKind::Timeline, "t").wait();
        CHECK(loaded.has_value());
        CHECK(router.getCount() == 1);
        CHECK(router.sameConnProofGets() == 1);
        CHECK(!router.sawAuthOnReady());
        // FE-3: callTrpc() query also verifies instance identity on the same keep-alive connection.
        auto queried = server::callTrpc(*docs, "timeline.get", R"({"id":"t"})", false).wait();
        CHECK(queried.has_value());
        CHECK(router.getCount() == 2);
        CHECK(router.sameConnProofGets() == 2);
        CHECK(!router.sawAuthOnReady());
    } else if (name == "identity-wrong") {
        auto result = save("t", kMutation, "r0");
        CHECK(!result && result.error().code == Errc::WrongServer);
        CHECK(router.postCount() == 0);
        CHECK(!router.sawAuthOnReady());
        // E-14: load() against a wrong-instance server must fail with WrongServer without sending GET /trpc.
        auto loaded = docs->load(DocumentKind::Timeline, "t").wait();
        CHECK(!loaded && loaded.error().code == Errc::WrongServer);
        CHECK(router.getCount() == 0);
        CHECK(!router.sawAuthOnReady());
        // FE-3: callTrpc() query against a wrong-instance server must fail with WrongServer without sending GET /trpc.
        auto queried = server::callTrpc(*docs, "timeline.get", R"({"id":"t"})", false).wait();
        CHECK(!queried && queried.error().code == Errc::WrongServer);
        CHECK(router.getCount() == 0);
        CHECK(!router.sawAuthOnReady());
    } else if (name == "identity-close") {
        // E-4 / N-6: if connection closes between /ready and POST, POST MUST fail without opening a second socket!
        auto result = save("t", kMutation, "r0");
        CHECK(!result && result.error().code == Errc::Offline);
        CHECK(router.acceptedCount() == 1);
        CHECK(router.postCount() == 0);
        CHECK(!router.sawAuthOnReady());
    } else if (name == "watch") {
        // Verify lazy WS connection: zero WS connections before watch().
        std::this_thread::sleep_for(std::chrono::milliseconds(20));
        CHECK(router.wsConnections() == 0);

        // A4-6: Scope to project p1 so foreign-proj, empty project_id, and p2 events are filtered out!
        docs->setProject("p1");

        auto rx = std::make_shared<InlineReceiver>();
        std::mutex evMutex;
        std::condition_variable evCv;
        std::vector<DocumentEvent> events;
        auto sub = docs->watch(DocumentKind::Timeline, "t1", rx, [&](const DocumentEvent& ev) {
            std::lock_guard lock(evMutex);
            events.push_back(ev);
            evCv.notify_all();
        });
        {
            std::unique_lock lock(evMutex);
            CHECK(evCv.wait_for(lock, std::chrono::seconds(5), [&] { return events.size() >= 4; }));
            // [0]: Initial Resync on Mode set to text ack
            CHECK(events[0].kind == DocumentKind::Timeline);
            CHECK(events[0].id.empty());
            CHECK(events[0].event == ChangeEvent::Resync);
            // [1]: Updated for t1 in project p1 (foreign-proj, missing project_id, t2, workflow filtered out)
            CHECK(events[1].kind == DocumentKind::Timeline);
            CHECK(events[1].id == "t1");
            CHECK(events[1].event == ChangeEvent::Updated);
            CHECK(events[1].revision.updatedAt == "2026-12-04T10:00:00Z");
            CHECK(events[1].revision.schemaVersion == 4);
            CHECK(events[1].writerInstance == "remote-editor");
            CHECK(textOf(events[1].ops).find("add") != std::string::npos);
            // [2]: Explicit Resync (allowed regardless of project_id)
            CHECK(events[2].kind == DocumentKind::Timeline);
            CHECK(events[2].id.empty());
            CHECK(events[2].event == ChangeEvent::Resync);
            // [3]: Deleted for t1 in project p1 (revision cleared); p2 event after it must NOT arrive!
            CHECK(events[3].kind == DocumentKind::Timeline);
            CHECK(events[3].id == "t1");
            CHECK(events[3].event == ChangeEvent::Deleted);
            CHECK(events[3].revision.updatedAt.empty());
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(40));
        {
            std::lock_guard lock(evMutex);
            CHECK(events.size() == 4);
        }
        CHECK(router.wsConnections() == 1);
    } else if (name == "pin-conflict") {
        // A4-2: Conflicting expectedInstance with shared ServerSession rejected at open(),
        // inheriting expectedInstance works, and pinned session refuses /ws bearer exposure.
        session::SessionOptions sOpts;
        sOpts.baseUrl = router.base();
        sOpts.token = "tok-pin";
        sOpts.expectedInstance = kSecret;
        auto created = session::ServerSession::create(std::move(sOpts));
        CHECK(created);
        auto sharedSession = std::move(created).value();

        // Conflicting expectedInstance -> Errc::Invalid
        server::ServerOptions badOpts;
        badOpts.session = sharedSession;
        badOpts.expectedInstance = "different-secret";
        auto bad = server::open(std::move(badOpts), grants);
        CHECK(!bad && bad.error().code == Errc::Invalid);

        // Empty expectedInstance inherits session->expectedInstance()
        server::ServerOptions goodOpts;
        goodOpts.session = sharedSession;
        auto good = server::open(std::move(goodOpts), grants);
        CHECK(good);
        auto pinnedDocs = std::move(good).value();

        // Pinned session refuses /ws connection (0 WS connections)
        auto rx = std::make_shared<InlineReceiver>();
        auto sub = pinnedDocs->watch(DocumentKind::Timeline, "t1", rx, [](const DocumentEvent&) {});
        std::this_thread::sleep_for(std::chrono::milliseconds(50));
        CHECK(router.wsConnections() == 0);

        CHECK(pinnedDocs->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) ==
              ShutdownStatus::Complete);
        CHECK(sharedSession->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) ==
              ShutdownStatus::Complete);
    } else if (name == "live-ops") {
        CHECK(docs->supportsLiveOps());
        auto snap = docs->getSnapshot("workflow", "wf1").wait();
        CHECK(snap && snap.value().revision == 3 && snap.value().history.undoDepth == 1);
        CHECK(snap.value().cursorEpoch == "ep1" && snap.value().cursorSeq == 7U);
        CHECK(snap.value().documentJson == R"({"graph":{"nodes":[],"edges":[]},"seed":9007199254740993,"a":1e-7})");

        auto deltas = docs->getDeltasSince("workflow", "wf1", 3).wait();
        CHECK(deltas && !deltas.value().fullReloadRequired && deltas.value().deltas.size() == 1);
        CHECK(deltas.value().deltas[0].revision == 4 && deltas.value().deltas[0].deltaJson.has_value());

        LiveApplyOpRequest opReq;
        opReq.kind = "workflow";
        opReq.id = "wf1";
        opReq.opJson = R"({"op":"addNode"})";
        opReq.expectedRevision = 3;
        opReq.mutationId = std::string(kMutation);
        auto opRes = docs->applyOp(opReq).wait();
        CHECK(opRes && opRes.value().revision == 4 && opRes.value().idMapJson.find("n1") != std::string::npos);

        // "sketch" alias normalizes to "image_document" on the REST URL.
        LiveApplyOpRequest sketchReq = opReq;
        sketchReq.kind = "sketch";
        sketchReq.id = "sk1";
        sketchReq.expectedRevision = 0;
        auto skRes = docs->applyOp(sketchReq).wait();
        CHECK(skRes && skRes.value().kind == "image_document");

        // 409 conflict preserves conflictCode + currentRevision in Error::subject.
        opReq.expectedRevision = 99;
        auto conflictRes = docs->applyOp(opReq).wait();
        CHECK(!conflictRes && conflictRes.error().code == Errc::Conflict);
        const Json cMeta = Json::parse(conflictRes.error().subject, nullptr, false);
        CHECK(cMeta.is_object() && cMeta.value("conflictCode", "") == "revision_conflict");
        CHECK(cMeta.value("currentRevision", -1) == 4);

        LiveApplyBatchRequest batchReq;
        batchReq.kind = "workflow";
        batchReq.id = "wf1";
        batchReq.opsJson = R"([{"op":"addNode"}])";
        batchReq.expectedRevision = 4;
        batchReq.mutationId = std::string(kMutation);
        auto batchOk = docs->applyBatch(batchReq).wait();
        CHECK(batchOk && batchOk.value().revision == 5);

        batchReq.label = "bad-batch";
        auto batchErr = docs->applyBatch(batchReq).wait();
        CHECK(!batchErr && batchErr.error().code == Errc::Invalid);
        const Json bMeta = Json::parse(batchErr.error().subject, nullptr, false);
        CHECK(bMeta.is_object() && bMeta.value("failedIndex", -1) == 1);

        LiveCommitPatchRequest patchReq;
        patchReq.kind = "model3d";
        patchReq.id = "m1";
        patchReq.expectedRevision = 1;
        patchReq.mutationId = std::string(kMutation);
        patchReq.payloadFormat = "snapshot_ref";
        patchReq.forwardPayload = "sha256:after";
        patchReq.inversePayload = "sha256:before";
        patchReq.fileBytes = jsonBytes("GLB");
        auto patchRes = docs->commitPatch(std::move(patchReq)).wait();
        CHECK(patchRes && patchRes.value().revision == 2);

        LiveUndoRequest undoReq;
        undoReq.kind = "workflow";
        undoReq.id = "wf1";
        undoReq.expectedRevision = 5;
        undoReq.mutationId = std::string(kMutation);
        undoReq.targetSeq = 3;
        auto undoRes = docs->undo(undoReq).wait();
        CHECK(undoRes && undoRes.value().revision == 6);
        auto redoRes = docs->redo(undoReq).wait();
        CHECK(redoRes && redoRes.value().revision == 6);

        LiveCheckpointRequest cpReq;
        cpReq.kind = "workflow";
        cpReq.id = "wf1";
        cpReq.saveType = "checkpoint";
        cpReq.materializedFileBytes = jsonBytes("ORA");
        auto cpRes = docs->checkpoint(std::move(cpReq)).wait();
        CHECK(cpRes && cpRes.value().fileHash == "abcd" && cpRes.value().versionId == "v9");

        LiveUiHintRequest hintReq;
        hintReq.kind = "workflow";
        hintReq.id = "wf1";
        hintReq.hintType = "focus_nodes";
        hintReq.payloadJson = R"({"nodeIds":["n1"]})";
        auto hintRes = docs->emitUiHint(std::move(hintReq)).wait();
        CHECK(hintRes);

        // Grant enforcement (CPP-85, CARBON-CRIT-1): a timeline-only session cannot access workflow/sketch live ops.
        server::ServerOptions deniedOpts;
        deniedOpts.baseUrl = router.base();
        DocumentGrants timelineOnly;
        timelineOnly.ownerId = "u1";
        timelineOnly.readDocuments = timelineOnly.writeDocuments = {DocumentKind::Timeline};
        auto openedDenied = server::open(std::move(deniedOpts), timelineOnly);
        CHECK(openedDenied);
        auto deniedDocs = std::move(openedDenied).value();
        CHECK(deniedDocs->getSnapshot("workflow", "wf1").wait().error().code == Errc::NotGranted);
        CHECK(deniedDocs->getDeltasSince("workflow", "wf1", 0).wait().error().code == Errc::NotGranted);
        LiveApplyOpRequest deniedOp = opReq;
        deniedOp.kind = "sketch";
        CHECK(deniedDocs->applyOp(deniedOp).wait().error().code == Errc::NotGranted);
        CHECK(deniedDocs->applyBatch(batchReq).wait().error().code == Errc::NotGranted);
        CHECK(deniedDocs->undo(undoReq).wait().error().code == Errc::NotGranted);
        CHECK(deniedDocs->redo(undoReq).wait().error().code == Errc::NotGranted);
        CHECK(deniedDocs->checkpoint({"workflow", "wf1"}).wait().error().code == Errc::NotGranted);
        CHECK(deniedDocs->emitUiHint({"workflow", "wf1", "focus", R"({})", {}, {}}).wait().error().code == Errc::NotGranted);
        CHECK(deniedDocs->getSnapshot("unknown_kind", "x").wait().error().code == Errc::Invalid);
        CHECK(deniedDocs->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) ==
              ShutdownStatus::Complete);

        // CARBON-CRIT-1: per-kind live-only grants + project-scoped reads/writes + mismatch denial.
        server::ServerOptions scriptOnlyOpts;
        scriptOnlyOpts.baseUrl = router.base();
        DocumentGrants scriptOnly;
        scriptOnly.ownerId = "u1";
        scriptOnly.readDocuments = scriptOnly.writeDocuments = {DocumentKind::Script};
        auto openedScriptOnly = server::open(std::move(scriptOnlyOpts), scriptOnly);
        CHECK(openedScriptOnly);
        auto scriptOnlyDocs = std::move(openedScriptOnly).value();
        for (const char* liveOnlyKind : {"model3d", "game", "text-document"}) {
            CHECK(scriptOnlyDocs->getSnapshot(liveOnlyKind, "x").wait().error().code == Errc::NotGranted);
            LiveCommitPatchRequest p;
            p.kind = liveOnlyKind;
            p.id = "x";
            p.mutationId = std::string(kMutation);
            p.payloadFormat = "snapshot_ref";
            p.forwardPayload = "a";
            p.inversePayload = "b";
            CHECK(scriptOnlyDocs->commitPatch(std::move(p)).wait().error().code == Errc::NotGranted);
        }
        CHECK(scriptOnlyDocs->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) ==
              ShutdownStatus::Complete);

        server::ServerOptions scopedOpts;
        scopedOpts.baseUrl = router.base();
        DocumentGrants scopedGrants;
        scopedGrants.ownerId = "u1";
        scopedGrants.projectId = "p1";
        scopedGrants.readDocuments = scopedGrants.writeDocuments = {DocumentKind::Workflow};
        scopedGrants.writeLiveDocuments = {"model3d"};
        auto openedScoped = server::open(std::move(scopedOpts), scopedGrants);
        CHECK(openedScoped);
        auto scopedDocs = std::move(openedScoped).value();

        // writeLiveDocuments={"model3d"} denies "game" and "text-document".
        CHECK(scopedDocs->getSnapshot("game", "g1").wait().error().code == Errc::NotGranted);
        CHECK(scopedDocs->getSnapshot("text-document", "t1").wait().error().code == Errc::NotGranted);
        const Json expectedScope{{"projects", Json::array({"p1"})}};
        // Empty projectId substitutes grants.projectId ("p1") as scope.projects=["p1"].
        auto scopedSnap = scopedDocs->getSnapshot("workflow", "wf1").wait();
        CHECK(scopedSnap);
        CHECK(router.last()["scope"] == expectedScope);
        auto scopedDeltas = scopedDocs->getDeltasSince("workflow", "wf1", 3).wait();
        CHECK(scopedDeltas);
        CHECK(router.last()["scope"] == expectedScope);
        LiveApplyOpRequest scopedOp;
        scopedOp.kind = "workflow";
        scopedOp.id = "wf1";
        scopedOp.opJson = R"({"op":"addNode"})";
        scopedOp.expectedRevision = 3;
        scopedOp.mutationId = std::string(kMutation);
        CHECK(scopedDocs->applyOp(scopedOp).wait());
        CHECK(router.last()["scope"] == expectedScope);
        // Explicit matching projectId succeeds and sends scope.projects=["p1"].
        scopedOp.projectId = "p1";
        CHECK(scopedDocs->applyOp(scopedOp).wait());
        CHECK(router.last()["scope"] == expectedScope);
        // Mismatched projectId is denied locally with Errc::NotGranted across live reads and writes.
        CHECK(scopedDocs->getSnapshot("workflow", "wf1", "p2").wait().error().code == Errc::NotGranted);
        CHECK(scopedDocs->getDeltasSince("workflow", "wf1", 3, "p2").wait().error().code == Errc::NotGranted);
        scopedOp.projectId = "p2";
        CHECK(scopedDocs->applyOp(scopedOp).wait().error().code == Errc::NotGranted);
        LiveApplyBatchRequest scopedBatch = batchReq;
        scopedBatch.projectId = "p2";
        CHECK(scopedDocs->applyBatch(scopedBatch).wait().error().code == Errc::NotGranted);
        LiveCommitPatchRequest scopedPatch;
        scopedPatch.kind = "model3d";
        scopedPatch.id = "m1";
        scopedPatch.mutationId = std::string(kMutation);
        scopedPatch.payloadFormat = "snapshot_ref";
        scopedPatch.forwardPayload = "a";
        scopedPatch.inversePayload = "b";
        scopedPatch.projectId = "p2";
        CHECK(scopedDocs->commitPatch(std::move(scopedPatch)).wait().error().code == Errc::NotGranted);
        LiveUndoRequest scopedUndo = undoReq;
        scopedUndo.projectId = "p2";
        CHECK(scopedDocs->undo(scopedUndo).wait().error().code == Errc::NotGranted);
        CHECK(scopedDocs->redo(scopedUndo).wait().error().code == Errc::NotGranted);
        CHECK(scopedDocs->checkpoint({"workflow", "wf1", std::nullopt, {}, {}, {}, {}, "p2"}).wait().error().code ==
              Errc::NotGranted);
        CHECK(scopedDocs->emitUiHint({"workflow", "wf1", "focus", R"({})", {}, "p2"}).wait().error().code ==
              Errc::NotGranted);
        CHECK(scopedDocs->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) ==
              ShutdownStatus::Complete);
    } else {
        throw std::runtime_error("unknown case");
    }
    CHECK(docs->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)) == ShutdownStatus::Complete);
}

} // namespace

int main(int argc, char** argv) {
    const tp::WsaGuard wsa;
    try {
        CHECK(argc == 2);
        run(argv[1]);
        std::cout << "PASS documents_server_loopback_" << argv[1] << '\n';
        return 0;
    } catch (const std::exception& error) {
        std::cerr << "FAIL " << (argc > 1 ? argv[1] : "") << ": " << error.what() << '\n';
        return 1;
    }
}
