// Documents on the local Write lane: the write instance of the documents
// module saves through document-services, with no server process (H:M6).
//   tst_host_documents save     load, save, lost-reply replay, edit B survives, conflict, file
//   tst_host_documents probe    an older local server keeps writes off, a current one does not
//   tst_host_documents schema   a database without the change_log triggers keeps writes off
//   tst_host_documents settings a tool rule written through the write instance survives a reopen (H:D29)
//   tst_host_documents create   migrateDatabase makes a new database that opens with local writes on
#include "nodetool/host/local/host.h"

#include <nlohmann/json.hpp>
#include <sqlite3.h>

#include <arpa/inet.h>
#include <netinet/in.h>
#include <sys/socket.h>
#include <unistd.h>

#include <array>
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include <iterator>
#include <string>
#include <thread>

namespace {

namespace fs = std::filesystem;
using namespace nodetool::host;
using Clock = std::chrono::steady_clock;
using Json = nlohmann::json;

int failures = 0;
#define CHECK(cond)                                                                 \
    do {                                                                            \
        if (!(cond)) {                                                              \
            ++failures;                                                             \
            std::fprintf(stderr, "%s:%d: CHECK failed: %s\n", __FILE__, __LINE__, #cond); \
        }                                                                           \
    } while (0)

std::string readText(const fs::path& path) {
    std::ifstream in(path, std::ios::binary);
    return {std::istreambuf_iterator<char>(in), {}};
}

std::string text(const Bytes& bytes) {
    return {reinterpret_cast<const char*>(bytes.view().data()), bytes.size()};  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): UTF-8 bytes
}

Bytes bytes(const std::string& s) {
    std::vector<std::byte> out(s.size());
    for (std::size_t i = 0; i < s.size(); ++i) out[i] = static_cast<std::byte>(s[i]);
    return Bytes(std::move(out));
}

struct Fixture {
    fs::path dir;
    fs::path database;
    fs::path folder;
    std::string timelineId;
    std::string updatedAt;
    local::LocalOptions options;
};

Fixture makeFixture() {
    Fixture f;
    f.dir = fs::temp_directory_path() / ("host-documents-" + std::to_string(::getpid()));
    fs::remove_all(f.dir);
    fs::create_directories(f.dir);
    f.database = f.dir / "nodetool.sqlite3";
    f.folder = f.dir / "project";
    const fs::path out = f.dir / "fixture.json";
    const std::string command = std::string("\"") + NODETOOL_NODE_EXECUTABLE + "\" \"" + NODETOOL_WRITE_FIXTURE_SCRIPT +
                                "\" \"" + f.database.string() + "\" \"" + f.folder.string() + "\" u1 > \"" + out.string() + "\"";
    CHECK(std::system(command.c_str()) == 0);
    const auto made = Json::parse(readText(out));
    f.timelineId = made.at("timelineId");
    f.updatedAt = made.at("updatedAt");
    const fs::path modules = NODETOOL_READ_MODULE_DIR;
    const auto load = [&](const char* name) {
        const std::string b = readText(modules / name);
        return std::vector<std::uint8_t>(b.begin(), b.end());
    };
    f.options.database = f.database;
    f.options.readBytecode = load("reads.bin");
    f.options.readManifest = readText(modules / "reads.manifest.json");
    f.options.writeBytecode = load("documents.bin");
    f.options.writeManifest = readText(modules / "documents.manifest.json");
    f.options.projectFolders = {f.folder};
    return f;
}

Grants grants() {
    Grants g;
    g.ownerId = "u1";
    g.readDocuments = {DocumentKind::Timeline};
    g.writeDocuments = {DocumentKind::Timeline};
    return g;
}

std::string body(const std::string& label) {
    return Json{{"document", {{"tracks", Json::array()}, {"clips", Json::array()},
                              {"markers", Json::array({{{"id", "m1"}, {"timeMs", 0}, {"label", label}}})}}}}.dump();
}

SaveRequest request(const Fixture& f, const std::string& mutation, const std::string& base, const std::string& label) {
    return SaveRequest{DocumentKind::Timeline, f.timelineId, std::string(32, mutation[0]), {base, 0}, bytes(body(label)), {}};
}

std::string projectFile(const Fixture& f) {
    for (const auto& entry : fs::recursive_directory_iterator(f.folder)) {
        if (entry.is_regular_file() && entry.path().string().ends_with(".timeline.json")) return readText(entry.path());
    }
    return {};
}

void save(const Fixture& f) {
    auto opened = local::LocalHost::open(f.options, grants());
    CHECK(opened.has_value());
    if (!opened) return;
    auto h = std::move(opened).value();
    Documents& docs = h->documents();

    auto loaded = std::move(docs.load(DocumentKind::Timeline, f.timelineId)).wait();
    CHECK(loaded && loaded.value().revision.updatedAt == f.updatedAt);

    auto invalid = std::move(docs.save(SaveRequest{DocumentKind::Timeline, f.timelineId, "A", {f.updatedAt, 0}, bytes(body("x")), {}})).wait();
    CHECK(!invalid && invalid.error().code == Errc::Invalid);

    // A: committed, then its reply is lost and it is delivered again.
    const auto start = Clock::now();
    auto a = std::move(docs.save(request(f, "a", f.updatedAt, "edit-a"))).wait();
    std::fprintf(stderr, "first save (with the write guest's start) %.0f ms\n",
                 std::chrono::duration<double, std::milli>(Clock::now() - start).count());
    CHECK(a && !a.value().replayed && !a.value().revision.updatedAt.empty() && !a.value().projectId.empty());
    if (!a) { std::fprintf(stderr, "save: %s\n", a.error().message.c_str()); return; }
    const std::string r1 = a.value().revision.updatedAt;
    // The save answers at its commit and writes the file after. The next
    // call on the Write lane starts after that.
    CHECK(std::move(docs.load(DocumentKind::Timeline, f.timelineId)).wait());
    CHECK(projectFile(f).find("edit-a") != std::string::npos);
    auto again = std::move(docs.save(request(f, "a", f.updatedAt, "edit-a"))).wait();
    CHECK(again && again.value().replayed && again.value().revision.updatedAt == r1);

    // B on the replayed revision survives, and a late replay of A leaves B.
    auto b = std::move(docs.save(request(f, "b", r1, "edit-b"))).wait();
    CHECK(b && !b.value().replayed);
    auto late = std::move(docs.save(request(f, "a", f.updatedAt, "edit-a"))).wait();
    CHECK(late && late.value().replayed && late.value().revision.updatedAt == r1);
    auto now = std::move(docs.load(DocumentKind::Timeline, f.timelineId)).wait();
    CHECK(now && text(now.value().body).find("edit-b") != std::string::npos);
    CHECK(projectFile(f).find("edit-b") != std::string::npos);

    // A new save on the old base is a conflict that names the stored revision.
    auto conflict = std::move(docs.save(request(f, "c", r1, "edit-c"))).wait();
    CHECK(!conflict && conflict.error().code == Errc::Conflict);
    if (!conflict && b) CHECK(conflict.error().subject == b.value().revision.updatedAt);

    Grants other = grants();
    other.writeDocuments.clear();
    auto readOnly = local::LocalHost::open(f.options, other);
    CHECK(readOnly.has_value());
    if (readOnly) {
        auto refused = std::move(readOnly.value()->documents().save(request(f, "d", r1, "x"))).wait();
        CHECK(!refused && refused.error().code == Errc::NotGranted);
    }
    CHECK(h->shutdown(Clock::now() + std::chrono::seconds(5)) == ShutdownStatus::Complete);
}

// Answers each connection on a loopback port with `reply` until stopped.
// Thread affinity: the server thread owns the listening socket.
class FakeServer {
public:
    explicit FakeServer(std::string reply) : m_fd(::socket(AF_INET, SOCK_STREAM, 0)) {
        sockaddr_in address{};
        address.sin_family = AF_INET;
        address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        ::bind(m_fd, reinterpret_cast<const sockaddr*>(&address), sizeof address);  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): sockets API
        socklen_t size = sizeof address;
        ::getsockname(m_fd, reinterpret_cast<sockaddr*>(&address), &size);  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): sockets API
        m_port = ntohs(address.sin_port);
        ::listen(m_fd, 4);
        m_thread = std::jthread([fd = m_fd, reply = std::move(reply)](std::stop_token stop) {
            for (;;) {
                const int client = ::accept(fd, nullptr, nullptr);
                if (client < 0) return;
                if (stop.stop_requested()) { ::close(client); return; }
                std::array<char, 1024> in{};
                (void)::recv(client, in.data(), in.size(), 0);
                (void)::send(client, reply.data(), reply.size(), 0);
                ::close(client);
            }
        });
    }
    ~FakeServer() {
        // A close does not wake accept on macOS: stop, then connect once.
        m_thread.request_stop();
        sockaddr_in address{};
        address.sin_family = AF_INET;
        address.sin_port = htons(m_port);
        address.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
        const int wake = ::socket(AF_INET, SOCK_STREAM, 0);
        (void)::connect(wake, reinterpret_cast<const sockaddr*>(&address), sizeof address);  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): sockets API
        m_thread.join();
        ::close(wake);
        ::close(m_fd);
    }
    std::uint16_t port() const { return m_port; }

private:
    int m_fd;
    std::uint16_t m_port = 0;
    std::jthread m_thread;  // the destructor stops and joins it before m_fd closes
};

void probe(const Fixture& f) {
    {
        FakeServer older("HTTP/1.1 200 OK\r\ncontent-type: application/json\r\n\r\n{\"status\":\"ok\"}");
        CHECK(local::probeLocalServer(older.port(), std::chrono::milliseconds(500)) == local::ServerProbe::OlderServer);
        auto options = f.options;
        options.localServerPort = older.port();
        auto opened = local::LocalHost::open(options, grants());
        CHECK(opened.has_value());
        if (opened) {
            auto refused = std::move(opened.value()->documents().save(request(f, "a", f.updatedAt, "x"))).wait();
            CHECK(!refused && refused.error().code == Errc::ServerOwnsFolder);
        }
    }
    {
        FakeServer current("HTTP/1.1 200 OK\r\nx-nodetool-change-log: 1\r\n\r\n{\"status\":\"ok\"}");
        CHECK(local::probeLocalServer(current.port(), std::chrono::milliseconds(500)) == local::ServerProbe::ChangeLogServer);
        auto options = f.options;
        options.localServerPort = current.port();
        auto opened = local::LocalHost::open(options, grants());
        CHECK(opened.has_value());
        if (opened) {
            auto saved = std::move(opened.value()->documents().save(request(f, "a", f.updatedAt, "edit-a"))).wait();
            CHECK(saved.has_value());
        }
    }
    std::uint16_t closed = 0;
    {
        FakeServer gone("");
        closed = gone.port();
    }
    CHECK(local::probeLocalServer(closed, std::chrono::milliseconds(500)) == local::ServerProbe::NoServer);
}

void schema(const Fixture& f) {
    CHECK(local::hasLocalWriteSchema(f.database));
    sqlite3* db = nullptr;
    CHECK(sqlite3_open(f.database.string().c_str(), &db) == SQLITE_OK);
    CHECK(sqlite3_exec(db, "drop trigger change_log_timeline_sequences_update", nullptr, nullptr, nullptr) == SQLITE_OK);
    sqlite3_close(db);
    CHECK(!local::hasLocalWriteSchema(f.database));
    auto opened = local::LocalHost::open(f.options, grants());
    CHECK(opened.has_value());
    if (opened) {
        auto refused = std::move(opened.value()->documents().save(request(f, "a", f.updatedAt, "x"))).wait();
        CHECK(!refused && refused.error().code == Errc::SchemaMismatch);
    }
}

// The settings procedures of the write instance, called as Host::settings()
// calls them. A second Host on the same database stands in for a restart.
void settings(const Fixture& f) {
    {
        auto opened = local::LocalHost::open(f.options, grants());
        CHECK(opened.has_value());
        if (!opened) return;
        auto call = opened.value()->writeCaller();
        auto empty = call("settings.toolRules", "{}", Priority::Interactive).wait();
        CHECK(empty && Json::parse(text(empty.value()))["alwaysAllow"].empty());
        auto set = call("settings.setToolRule", R"({"name":"web_fetch","rule":"always_allow"})", Priority::Interactive).wait();
        CHECK(set && Json::parse(text(set.value()))["alwaysAllow"] == Json::array({"web_fetch"}));
        auto bad = call("settings.setToolRule", R"({"name":"","rule":"always_allow"})", Priority::Interactive).wait();
        CHECK(!bad && bad.error().code == Errc::Invalid);
        auto listed = call("settings.list", "{}", Priority::Interactive).wait();
        CHECK(listed && Json::parse(text(listed.value()))["settings"].is_array());
    }
    auto reopened = local::LocalHost::open(f.options, grants());
    CHECK(reopened.has_value());
    if (!reopened) return;
    auto again = reopened.value()->writeCaller()("settings.toolRules", "{}", Priority::Interactive).wait();
    CHECK(again && Json::parse(text(again.value()))["alwaysAllow"] == Json::array({"web_fetch"}));
    // The row the web Settings page reads (tool-permission-rules.ts).
    sqlite3* raw = nullptr;
    CHECK(sqlite3_open_v2(f.database.string().c_str(), &raw, SQLITE_OPEN_READONLY, nullptr) == SQLITE_OK);
    const std::unique_ptr<sqlite3, decltype(&sqlite3_close)> db(raw, &sqlite3_close);
    sqlite3_stmt* stmt = nullptr;
    CHECK(sqlite3_prepare_v2(db.get(), "select value from nodetool_settings where user_id = 'u1' and key = 'tool_permissions.always_allow'", -1, &stmt, nullptr) == SQLITE_OK);
    const std::unique_ptr<sqlite3_stmt, decltype(&sqlite3_finalize)> owned(stmt, &sqlite3_finalize);
    CHECK(stmt && sqlite3_step(stmt) == SQLITE_ROW &&
          std::string(reinterpret_cast<const char*>(sqlite3_column_text(stmt, 0))) == R"(["web_fetch"])");  // NOLINT(cppcoreguidelines-pro-type-reinterpret-cast): SQLite text
}

// A first start: no database file. migrateDatabase creates and migrates it,
// and a second run applies nothing.
void create(const Fixture& f) {
    local::LocalOptions options = f.options;
    options.database = f.dir / "data" / "first" / "nodetool.sqlite3";
    CHECK(!fs::exists(options.database));
    CHECK(local::LocalHost::open(options, grants()).error().code == Errc::NotFound);
    auto made = local::migrateDatabase(options);
    CHECK(made.has_value());
    if (!made) {
        std::fprintf(stderr, "migrate: %s\n", made.error().message.c_str());
        return;
    }
    CHECK(made.value() > 0);
    auto again = local::migrateDatabase(options);
    CHECK(again && again.value() == 0);
    auto opened = local::LocalHost::open(options, grants());
    CHECK(opened.has_value());
    if (!opened) return;
    auto set = opened.value()->writeCaller()("settings.setToolRule", R"({"name":"web_fetch","rule":"always_allow"})",
                                             Priority::Interactive).wait();
    CHECK(set && Json::parse(text(set.value()))["alwaysAllow"] == Json::array({"web_fetch"}));
}

} // namespace

int main(int argc, char** argv) {
    const std::string which = argc > 1 ? argv[1] : "save";
    const Fixture f = makeFixture();
    if (which == "save") save(f);
    if (which == "probe") probe(f);
    if (which == "schema") schema(f);
    if (which == "settings") settings(f);
    if (which == "create") create(f);
    fs::remove_all(f.dir);
    std::fprintf(stderr, "%s: %d failure(s)\n", which.c_str(), failures);
    return failures == 0 ? 0 : 1;
}
