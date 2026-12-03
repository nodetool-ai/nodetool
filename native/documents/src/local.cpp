#include <nodetool/documents/local.h>

#include "write_lane.h"

#include <nlohmann/json.hpp>
#include <sqlite3.h>

#include <algorithm>
#include <array>
#include <cctype>
#include <cerrno>
#include <cstring>
#include <memory>
#include <mutex>
#include <random>

#include <arpa/inet.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <poll.h>
#include <sys/socket.h>
#include <unistd.h>

namespace nodetool::documents::local {

namespace {

using Json = nlohmann::json;

template<class T> Op<T> failed(Error error) {
    Completion<T> completion;
    auto op = completion.operation();
    completion.complete(std::move(error));
    return op;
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

std::string newInstanceId() {
    std::random_device random;
    static constexpr char hex[] = "0123456789abcdef";
    std::string id;
    id.reserve(32);
    for (int i = 0; i < 32; ++i) id.push_back(hex[random() & 0xfU]);
    return id;
}

// Owns one socket descriptor. Calling thread only.
struct Socket {
    int fd = -1;
    explicit Socket(int d) : fd(d) {}
    ~Socket() {
        if (fd >= 0) ::close(fd);
    }
    Socket(const Socket&) = delete;
    Socket& operator=(const Socket&) = delete;
};

bool waitFor(int fd, short events, std::chrono::milliseconds timeout) {
    pollfd p{fd, events, 0};
    return ::poll(&p, 1, static_cast<int>(timeout.count())) == 1 &&
           (static_cast<unsigned short>(p.revents) & static_cast<unsigned short>(events)) != 0;
}

// Three per kind table (CHANGE_LOG_TABLES of @nodetool-ai/models).
constexpr int kChangeLogTriggers = 30;

} // namespace

ServerProbe probeLocalServer(std::uint16_t port, std::chrono::milliseconds timeout) {
    Socket s(::socket(AF_INET, SOCK_STREAM, 0));
    if (s.fd < 0) return ServerProbe::NoServer;
    const int flags = ::fcntl(s.fd, F_GETFL);
    if (flags >= 0) {
        ::fcntl(s.fd, F_SETFL, static_cast<int>(static_cast<unsigned>(flags) | static_cast<unsigned>(O_NONBLOCK)));
    }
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
    if (::send(s.fd, request.data(), request.size(), 0) != static_cast<ssize_t>(request.size())) {
        return ServerProbe::NoServer;
    }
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
    std::transform(lower.begin(), lower.end(), lower.begin(),
                   [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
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
           count("select count(*) from sqlite_master where type = 'trigger' and tbl_name <> 'change_log' and name like 'change_log_%'") ==
               kChangeLogTriggers;
}

Result<std::size_t> migrateDatabase(const LocalOptions& options) {
    if (options.writeBytecode.empty()) {
        return Error{Errc::Invalid, "migrateDatabase needs the write module", "writeBytecode"};
    }
    std::error_code error;
    std::filesystem::create_directories(options.database.parent_path(), error);
    if (error) return Error{Errc::Internal, "cannot make the data folder: " + error.message(), "database"};
    auto lane = WriteLane::open({options.writeBytecode, options.writeManifest, options.database, "migrate",
                                 options.writeHeapBytes, options.projectFolders});
    auto answer = lane->call("migrate", "{}", Priority::Interactive).wait();
    (void)lane->shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(5));
    if (!answer) return answer.error();
    const auto& bytes = answer.value();
    try {
        const auto parsed = nlohmann::json::parse(
            std::string_view(reinterpret_cast<const char*>(bytes.view().data()), bytes.size()));  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes
        return parsed.at("applied").size();
    } catch (const nlohmann::json::exception& e) {
        return Error{Errc::Internal, std::string("the migrate answer is not valid: ") + e.what(), "migrate"};
    }
}

// Thread-safe: grantsMutex guards grants.projectId; all other fields are immutable after construction.
struct LocalDocuments::Shared {
    Shared(std::shared_ptr<WriteLane> w, Error r, DocumentGrants g, std::string id)
        : writes(std::move(w)), refusal(std::move(r)), grants(std::move(g)), instanceId(std::move(id)) {}

    std::shared_ptr<WriteLane> writes;
    Error refusal;
    mutable std::mutex grantsMutex;
    DocumentGrants grants;
    const std::string instanceId;

    Op<SaveResult> save(SaveRequest request) const {
        if (!detail::mutationIdValid(request.mutationId) || request.base.updatedAt.empty()) {
            return failed<SaveResult>(Error{Errc::Invalid, "a save needs a 32-hex mutationId and a base revision", {}});
        }
        {
            std::lock_guard lock(grantsMutex);
            if (!granted(grants.writeDocuments, request.kind)) {
                return failed<SaveResult>(Error{Errc::NotGranted, "document grant denied", "writeDocuments"});
            }
        }
        if (!writes) return failed<SaveResult>(refusal);
        const Json body = Json::parse(textOf(request.body), nullptr, false);
        if (!body.is_object()) return failed<SaveResult>(Error{Errc::Invalid, "save input is not a JSON object", {}});
        const std::string editing = request.editingInstance.empty() ? instanceId : request.editingInstance;
        Json input = request.kind == DocumentKind::Workflow ? Json{{"body", body}} : body;
        input["kind"] = saveKindName(request.kind);
        input["id"] = request.id;
        input["baseUpdatedAt"] = request.base.updatedAt;
        input["mutationId"] = request.mutationId;
        input["editingInstance"] = editing;
        Completion<SaveResult> out;
        auto op = out.operation();
        detail::link(writes->call("save", input.dump(), Priority::Interactive), out,
                     [](Result<Bytes> reply, Completion<SaveResult> done) {
                         if (!reply) {
                             done.complete(reply.error());
                             return;
                         }
                         const Json row = Json::parse(textOf(reply.value()), nullptr, false);
                         if (!row.is_object()) {
                             done.complete(Error{Errc::Corrupt, "save reply is not a JSON object", {}});
                             return;
                         }
                         SaveResult result{revisionOf(row), row.value("projectId", std::string()),
                                           row.value("replayed", false)};
                         if (result.revision.updatedAt.empty()) {
                             done.complete(Error{Errc::Corrupt, "save reply has no updatedAt", {}});
                             return;
                         }
                         done.complete(std::move(result));
                     });
        return op;
    }
};

Result<std::unique_ptr<LocalDocuments>> LocalDocuments::open(LocalOptions options, DocumentGrants grants) {
    if (grants.ownerId.empty()) {
        return Error{Errc::Invalid, "local Documents needs DocumentGrants::ownerId", "ownerId"};
    }
    std::error_code error;
    if (!std::filesystem::is_regular_file(options.database, error)) {
        return Error{Errc::NotFound, "no NodeTool database at " + options.database.string(), "database"};
    }
    Error refusal{Errc::Unsupported, "local document writes are not configured", "documents"};
    std::shared_ptr<WriteLane> writes;
    if (!options.writeBytecode.empty()) {
        if (!hasLocalWriteSchema(options.database)) {
            refusal = Error{Errc::SchemaMismatch, "the database has no change_log or document_mutations", "database"};
        } else if (options.localServerPort != 0 &&
                   probeLocalServer(options.localServerPort, std::chrono::milliseconds(500)) == ServerProbe::OlderServer) {
            refusal = Error{Errc::ServerOwnsFolder, "a local server without change_log owns this folder", "documents"};
        } else {
            WriteLaneOptions write{std::move(options.writeBytecode), std::move(options.writeManifest), options.database,
                                   grants.ownerId, options.writeHeapBytes, std::move(options.projectFolders)};
            writes = std::shared_ptr<WriteLane>(WriteLane::open(std::move(write)));
        }
    }
    return std::make_unique<LocalDocuments>(std::move(writes), std::move(refusal), std::move(grants), newInstanceId());
}

LocalDocuments::LocalDocuments(std::shared_ptr<WriteLane> writes, Error refusal, DocumentGrants grants,
                               std::string instanceId)
    : m_shared(std::make_shared<Shared>(std::move(writes), std::move(refusal), std::move(grants),
                                        std::move(instanceId))) {}

LocalDocuments::~LocalDocuments() { (void)shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(2)); }

std::function<Op<Bytes>(std::string, std::string, Priority)> LocalDocuments::writeCaller() const {
    return [shared = m_shared](std::string procedure, std::string input, Priority priority) {
        if (!shared->writes) return failed<Bytes>(shared->refusal);
        return shared->writes->call(std::move(procedure), std::move(input), priority);
    };
}

Op<DocumentEnvelope> LocalDocuments::load(DocumentKind kind, std::string id, Priority p) {
    {
        std::lock_guard lock(m_shared->grantsMutex);
        if (!granted(m_shared->grants.readDocuments, kind) && !granted(m_shared->grants.writeDocuments, kind)) {
            return failed<DocumentEnvelope>(Error{Errc::NotGranted, "document grant denied", "readDocuments"});
        }
    }
    if (!m_shared->writes) return failed<DocumentEnvelope>(m_shared->refusal);
    Completion<DocumentEnvelope> out;
    auto op = out.operation();
    const Json input = {{"kind", documentKindName(kind)}, {"id", id}};
    detail::link(m_shared->writes->call("load", input.dump(), p), out,
                 [kind, id](Result<Bytes> reply, Completion<DocumentEnvelope> done) {
                     if (!reply) {
                         done.complete(reply.error());
                         return;
                     }
                     const std::string text = textOf(reply.value());
                     const Json row = Json::parse(text, nullptr, false);
                     if (!row.is_object()) {
                         done.complete(Error{Errc::Corrupt, "load reply is not a JSON object", {}});
                         return;
                     }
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

std::string_view LocalDocuments::instanceId() const noexcept { return m_shared->instanceId; }

DocumentGrants LocalDocuments::grants() const {
    std::lock_guard lock(m_shared->grantsMutex);
    return m_shared->grants;
}

void LocalDocuments::setProject(std::string projectId) {
    std::lock_guard lock(m_shared->grantsMutex);
    m_shared->grants.projectId = std::move(projectId);
}

ShutdownStatus LocalDocuments::shutdown(std::chrono::steady_clock::time_point deadline) {
    const auto writes = m_shared->writes ? m_shared->writes->shutdown(deadline) : ShutdownStatus::Complete;
    const auto work = m_work->shutdown(deadline);
    return writes == ShutdownStatus::Complete ? work : writes;
}

std::function<Op<SaveResult>(SaveRequest)> LocalDocuments::saver() const {
    return [shared = m_shared](SaveRequest request) { return shared->save(std::move(request)); };
}

} // namespace nodetool::documents::local
