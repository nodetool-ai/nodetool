#include "start.h"

#include <cerrno>
#include <cstdlib>
#include <ctime>
#include <sstream>
#include <thread>

#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

namespace nodetool::daemon::server {
namespace fs = std::filesystem;
using Json = nlohmann::json;

namespace {

Json readJsonFile(const fs::path& path) {
    std::ifstream in(path);
    if (!in) return nullptr;
    std::stringstream text;
    text << in.rdbuf();
    return Json::parse(text.str(), nullptr, false);
}

std::string textOf(const Json& json, const char* key) {
    if (!json.is_object()) return {};
    const auto it = json.find(key);
    return it != json.end() && it->is_string() ? it->get<std::string>() : std::string();
}

} // namespace

Json launchResultForHolder(const datastore::LockHolder& holder, const transport::Endpoint& endpoint,
                           std::chrono::milliseconds recordWait) {
    if (holder.appName == wire::kDaemonLockAppName) {
        if (wire::sameFileName(holder.database, endpoint.fileName, endpoint.caseRule)) {
            return {{"result", "lost_race"}, {"instanceId", holder.instanceId}, {"draining", holder.draining}, {"pid", holder.pid}};
        }
        return {{"result", "other_database"}, {"database", (endpoint.dbDir / holder.database).string()}, {"instanceId", holder.instanceId}};
    }
    if (holder.appName == kNodeServerAppName) {
        // A record matches only when it is the lock holder's and names this
        // database. A crashed server's record, or one for another database, is ignored.
        const auto until = std::chrono::steady_clock::now() + recordWait;
        while (true) {
            const Json record = readJsonFile(endpoint.dbDir / "server.instance.json");
            const std::string baseUrl = textOf(record, "baseUrl");
            if (!baseUrl.empty() && !holder.instanceId.empty() && textOf(record, "instanceId") == holder.instanceId &&
                transport::namesDatabase(endpoint, textOf(record, "dbPath"))) {
                return {{"result", "server_owns"}, {"baseUrl", baseUrl}, {"instanceId", holder.instanceId}};
            }
            if (std::chrono::steady_clock::now() >= until) break;
            std::this_thread::sleep_for(std::chrono::milliseconds(50));
        }
        return {{"result", "server_owns"}, {"instanceId", holder.instanceId}};
    }
    return {{"result", "busy"}, {"holder", holder.appName}, {"pid", holder.pid}};
}

void sendLaunchResult(int statusFd, const Json& result) noexcept {
    if (statusFd < 0) return;
    transport::Fd fd(statusFd);
    try {
        const std::string line = result.dump() + "\n";
        std::size_t done = 0;
        while (done < line.size()) {
            const ssize_t n = ::write(fd.get(), line.data() + done, line.size() - done);
            if (n < 0 && errno == EINTR) continue;
            if (n <= 0) break;
            done += static_cast<std::size_t>(n);
        }
    } catch (...) {
        // The launcher reads a closed channel as "the daemon died".
        fd.reset();
    }
}

Result<void> writeDaemonRecord(const fs::path& dbDir, const wire::DaemonRecord& record) {
    const fs::path target = wire::daemonRecordPath(dbDir);
    const fs::path temporary = dbDir / ("daemon.json." + std::to_string(::getpid()) + ".tmp");
    const std::string text = wire::toJson(record).dump(2) + "\n";
    transport::Fd fd(::open(temporary.c_str(), O_WRONLY | O_CREAT | O_TRUNC | O_CLOEXEC | O_NOFOLLOW, 0600));
    if (!fd.valid()) return Error{Errc::Internal, "cannot write " + temporary.string(), {}};
    if (auto written = transport::writeAllFile(fd.get(), text); !written) return written.error();
    fd.reset();
    if (::rename(temporary.c_str(), target.c_str()) != 0) {
        (void)::unlink(temporary.c_str());
        return Error{Errc::Internal, "cannot replace " + target.string(), {}};
    }
    return {};
}

fs::path findModuleDir() {
    std::error_code ec;
    if (const char* env = std::getenv("NODETOOL_MODULE_DIR"); env != nullptr && *env != '\0') return env;
    const fs::path self = transport::selfExecutable();
    if (self.empty()) return {};
#if defined(__APPLE__)
    if (const fs::path bundled = self.parent_path().parent_path() / "Resources" / "modules"; fs::is_directory(bundled, ec)) {
        return bundled;
    }
#endif
    if (const fs::path beside = self.parent_path() / "modules"; fs::is_directory(beside, ec)) return beside;
    return {};
}

Log::Log(const fs::path& dbDir) : m_path(wire::daemonLogPath(dbDir)) {
    std::error_code ec;
    fs::create_directories(m_path.parent_path(), ec);
    rotateIfLarge();
    m_out.open(m_path, std::ios::app);
}

void Log::rotateIfLarge() {
    std::error_code ec;
    const auto size = fs::file_size(m_path, ec);
    if (ec || size < wire::kDaemonLogRotateBytes) return;
    // Two files are kept: daemon.log and daemon.log.1.
    if (m_out.is_open()) m_out.close();
    fs::path old = m_path;
    old += ".1";
    fs::rename(m_path, old, ec);
    m_written = 0;
}

void Log::line(std::string_view level, std::string_view text) {
    if (m_written > (1U << 20U)) {
        rotateIfLarge();
        m_written = 0;
    }
    if (!m_out.is_open()) m_out.open(m_path, std::ios::app);
    if (!m_out) return;
    m_out << transport::nowMs() << ' ' << level << ' ' << text << '\n';
    m_out.flush();
    m_written += text.size() + 32;
}

} // namespace nodetool::daemon::server
