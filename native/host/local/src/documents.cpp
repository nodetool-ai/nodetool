#include "nodetool/host/local/documents.h"

#include <nlohmann/json.hpp>
#include <sqlite3.h>

#include <algorithm>
#include <array>
#include <cctype>
#include <cstring>
#include <memory>

#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

namespace nodetool::host::local {

namespace {

using Json = nlohmann::json;

template<class T> Op<T> failed(Error error) {
    Completion<T> completion;
    auto op = completion.operation();
    completion.complete(std::move(error));
    return op;
}

std::string_view saveKindOf(DocumentKind kind) {
    switch (kind) {
    case DocumentKind::Workflow: return "workflow";
    case DocumentKind::Script: return "script";
    case DocumentKind::Storyboard: return "storyboard";
    case DocumentKind::ImageDocument: return "sketch";
    case DocumentKind::Timeline: return "timeline";
    }
    return {};
}

std::string_view loadKindOf(DocumentKind kind) {
    return kind == DocumentKind::ImageDocument ? std::string_view("image_document") : saveKindOf(kind);
}

std::string textOf(const Bytes& bytes) {
    const auto view = bytes.view();
    return {reinterpret_cast<const char*>(view.data()), view.size()};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 JSON bytes
}

Bytes bytesOf(const std::string& text) {
    std::vector<std::byte> out(text.size());
    std::memcpy(out.data(), text.data(), text.size());
    return Bytes(std::move(out));
}

// A row's revision, camelCase or, for a workflow row, snake_case.
Revision revisionOf(const Json& row) {
    Revision revision;
    if (row.contains("updatedAt") && row["updatedAt"].is_string()) revision.updatedAt = row["updatedAt"];
    else if (row.contains("updated_at") && row["updated_at"].is_string()) revision.updatedAt = row["updated_at"];
    const char* versionKey = row.contains("schemaVersion") ? "schemaVersion" : "schema_version";
    if (row.contains(versionKey) && row[versionKey].is_number_integer()) revision.schemaVersion = row[versionKey];
    return revision;
}

template<class K> bool granted(const std::vector<K>& kinds, K kind) {
    return std::find(kinds.begin(), kinds.end(), kind) != kinds.end();
}

// Owns one socket descriptor.
struct Socket {
    int fd = -1;
    explicit Socket(int d) : fd(d) {}
    ~Socket() { if (fd >= 0) ::close(fd); }
    Socket(const Socket&) = delete;
    Socket& operator=(const Socket&) = delete;
};

bool waitFor(int fd, short events, std::chrono::milliseconds timeout) {
    pollfd p{fd, events, 0};
    return ::poll(&p, 1, static_cast<int>(timeout.count())) == 1 && (p.revents & events) != 0;
}

// Three per kind table (CHANGE_LOG_TABLES of @nodetool-ai/models).
constexpr int kChangeLogTriggers = 30;

} // namespace

ServerProbe probeLocalServer(std::uint16_t port, std::chrono::milliseconds timeout) {
    Socket s(::socket(AF_INET, SOCK_STREAM, 0));
    if (s.fd < 0) return ServerProbe::NoServer;
    ::fcntl(s.fd, F_SETFL, ::fcntl(s.fd, F_GETFL) | O_NONBLOCK);
    sockaddr_in address{};
    address.sin_family = AF_INET;
    address.sin_port = htons(port);
    address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
    if (::connect(s.fd, reinterpret_cast<const sockaddr*>(&address), sizeof address) != 0) {  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): the sockets API
        if (errno != EINPROGRESS || !waitFor(s.fd, POLLOUT, timeout)) return ServerProbe::NoServer;
        int error = 0;
        socklen_t size = sizeof error;
        if (::getsockopt(s.fd, SOL_SOCKET, SO_ERROR, &error, &size) != 0 || error != 0) return ServerProbe::NoServer;
    }
    const std::string request = "GET /ready HTTP/1.0\r\nHost: 127.0.0.1:" + std::to_string(port) + "\r\n\r\n";
    if (::send(s.fd, request.data(), request.size(), 0) != static_cast<ssize_t>(request.size())) return ServerProbe::NoServer;
    std::string reply;
    std::array<char, 4096> buffer{};
    while (reply.find("\r\n\r\n") == std::string::npos && reply.size() < 65536) {
        if (!waitFor(s.fd, POLLIN, timeout)) break;
        const auto n = ::recv(s.fd, buffer.data(), buffer.size(), 0);
        if (n <= 0) break;
        reply.append(buffer.data(), static_cast<std::size_t>(n));
    }
    if (reply.rfind("HTTP/", 0) != 0) return ServerProbe::NoServer;
    std::string lower = reply.substr(0, reply.find("\r\n\r\n"));
    std::transform(lower.begin(), lower.end(), lower.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return lower.find("\r\nx-nodetool-change-log: 1") != std::string::npos ? ServerProbe::ChangeLogServer
                                                                             : ServerProbe::OlderServer;
}

bool hasLocalWriteSchema(const std::filesystem::path& database) {
    sqlite3* raw = nullptr;
    const int opened = sqlite3_open_v2(database.string().c_str(), &raw, SQLITE_OPEN_READONLY, nullptr);
    const std::unique_ptr<sqlite3, decltype(&sqlite3_close)> db(raw, &sqlite3_close);
    if (opened != SQLITE_OK) return false;
    const auto count = [&](const char* sql) {
        sqlite3_stmt* stmt = nullptr;
        if (sqlite3_prepare_v2(db.get(), sql, -1, &stmt, nullptr) != SQLITE_OK) return -1;
        const std::unique_ptr<sqlite3_stmt, decltype(&sqlite3_finalize)> owned(stmt, &sqlite3_finalize);
        return sqlite3_step(stmt) == SQLITE_ROW ? sqlite3_column_int(stmt, 0) : -1;
    };
    return count("select count(*) from sqlite_master where type = 'table' and name in ('document_mutations', 'change_log')") == 2 &&
           count("select count(*) from sqlite_master where type = 'trigger' and tbl_name <> 'change_log' and name like 'change_log_%'") == kChangeLogTriggers;
}

// Immutable after construction.
struct LocalDocuments::Shared {
    std::shared_ptr<ReadLane> writes;
    Error refusal;
    std::vector<DocumentKind> readKinds;
    std::vector<DocumentKind> writeKinds;
    std::string instanceId;

    Op<SaveResult> save(SaveRequest request) const {
        if (!detail::mutationIdValid(request.mutationId) || request.base.updatedAt.empty())
            return failed<SaveResult>(Error{Errc::Invalid, "a save needs a 32-hex mutationId and a base revision", {}});
        if (!granted(writeKinds, request.kind))
            return failed<SaveResult>(Error{Errc::NotGranted, "document grant denied", "writeDocuments"});
        if (!writes) return failed<SaveResult>(refusal);
        const Json body = Json::parse(textOf(request.body), nullptr, false);
        if (!body.is_object()) return failed<SaveResult>(Error{Errc::Invalid, "save input is not a JSON object", {}});
        const std::string editing = request.editingInstance.empty() ? instanceId : request.editingInstance;
        Json input = request.kind == DocumentKind::Workflow ? Json{{"body", body}} : body;
        input["kind"] = saveKindOf(request.kind);
        input["id"] = request.id;
        input["baseUpdatedAt"] = request.base.updatedAt;
        input["mutationId"] = request.mutationId;
        input["editingInstance"] = editing;
        Completion<SaveResult> out;
        auto op = out.operation();
        detail::link(writes->call("save", input.dump(), Priority::Interactive), out,
            [](Result<Bytes> reply, Completion<SaveResult> done) {
                if (!reply) { done.complete(reply.error()); return; }
                const Json row = Json::parse(textOf(reply.value()), nullptr, false);
                if (!row.is_object()) { done.complete(Error{Errc::Corrupt, "save reply is not a JSON object", {}}); return; }
                SaveResult result{revisionOf(row), row.value("projectId", std::string()), row.value("replayed", false)};
                if (result.revision.updatedAt.empty()) { done.complete(Error{Errc::Corrupt, "save reply has no updatedAt", {}}); return; }
                done.complete(std::move(result));
            });
        return op;
    }
};

LocalDocuments::LocalDocuments(std::shared_ptr<ReadLane> writes, Error refusal, std::vector<DocumentKind> readKinds,
                               std::vector<DocumentKind> writeKinds, std::string instanceId)
    : m_shared(std::make_shared<const Shared>(Shared{std::move(writes), std::move(refusal), std::move(readKinds),
                                                      std::move(writeKinds), std::move(instanceId)})) {}

Op<DocumentEnvelope> LocalDocuments::load(DocumentKind kind, std::string id, Priority p) {
    if (!granted(m_shared->readKinds, kind) && !granted(m_shared->writeKinds, kind))
        return failed<DocumentEnvelope>(Error{Errc::NotGranted, "document grant denied", "readDocuments"});
    if (!m_shared->writes) return failed<DocumentEnvelope>(m_shared->refusal);
    Completion<DocumentEnvelope> out;
    auto op = out.operation();
    const Json input = {{"kind", loadKindOf(kind)}, {"id", id}};
    detail::link(m_shared->writes->call("load", input.dump(), p), out,
        [kind, id](Result<Bytes> reply, Completion<DocumentEnvelope> done) {
            if (!reply) { done.complete(reply.error()); return; }
            const std::string text = textOf(reply.value());
            const Json row = Json::parse(text, nullptr, false);
            if (!row.is_object()) { done.complete(Error{Errc::Corrupt, "load reply is not a JSON object", {}}); return; }
            done.complete(DocumentEnvelope{kind, id, revisionOf(row), bytesOf(text)});
        });
    return op;
}

Op<DocumentEnvelope> LocalDocuments::create(DocumentKind, Bytes) {
    return failed<DocumentEnvelope>(Error{Errc::Unsupported, "create is not in the local backend yet", {}});
}

Op<SaveResult> LocalDocuments::save(SaveRequest request) { return m_shared->save(std::move(request)); }

Op<void> LocalDocuments::remove(DocumentKind, std::string) {
    return failed<void>(Error{Errc::Unsupported, "remove is not in the local backend yet", {}});
}

std::function<Op<SaveResult>(SaveRequest)> LocalDocuments::saver() const {
    return [shared = m_shared](SaveRequest request) { return shared->save(std::move(request)); };
}

} // namespace nodetool::host::local
