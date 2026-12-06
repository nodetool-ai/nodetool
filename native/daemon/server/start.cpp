#include "start.h"

#include <cerrno>
#include <cstdlib>
#include <ctime>
#include <sstream>
#include <thread>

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
        return {{"result", "other_database"}, {"database", wire::pathUtf8(endpoint.dbDir / wire::pathFromUtf8(holder.database))}, {"instanceId", holder.instanceId}};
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
    try {
        // The launcher reads a channel that closes with no line as "the daemon died".
        (void)transport::writeAllFile(statusFd, result.dump() + "\n");
    } catch (...) {  // NOLINT(bugprone-empty-catch): the close below is the answer
        // No line was written: the launcher reads that as "the daemon died".
    }
    transport::closeFile(statusFd);
}

void removeDaemonRecord(const fs::path& dbDir) noexcept {
    std::error_code ec;
    (void)fs::remove(wire::daemonRecordPath(dbDir), ec);
}

fs::path findModuleDir() {
    std::error_code ec;
    if (const std::string env = wire::envUtf8("NODETOOL_MODULE_DIR"); !env.empty()) return wire::pathFromUtf8(env);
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
