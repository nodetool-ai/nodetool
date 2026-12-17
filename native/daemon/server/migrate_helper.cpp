#include "migrate_helper.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

#include <system_error>

namespace nodetool::daemon::server {
namespace fs = std::filesystem;

namespace {

constexpr std::string_view kSubject = "migration_failed";
#if defined(_WIN32)
constexpr std::string_view kHelperName = "nodetool-migrate.exe";
#else
constexpr std::string_view kHelperName = "nodetool-migrate";
#endif

// The last lines of the helper's output, on one line.
std::string tail(std::string text) {
    while (!text.empty() && (text.back() == '\n' || text.back() == '\r')) text.pop_back();
    constexpr std::size_t kKeep = 600;
    if (text.size() > kKeep) text.erase(0, text.size() - kKeep);
    for (char& c : text) {
        if (c == '\n' || c == '\r') c = ' ';
    }
    return text;
}

Error failure(std::string message) { return Error{Errc::Internal, std::move(message), std::string(kSubject)}; }

} // namespace

fs::path findMigrateHelper() {
    const fs::path self = transport::selfExecutable();
    if (self.empty()) return {};
    std::error_code ec;
    const fs::path beside = self.parent_path() / kHelperName;
    return fs::is_regular_file(beside, ec) ? beside : fs::path();
}

Result<void> runMigrateHelper(const MigrateRun& run) {
    const fs::path helper = run.helper.empty() ? findMigrateHelper() : run.helper;
    if (helper.empty()) return failure("nodetool-migrate was not found beside the daemon");
    const std::vector<std::string> args = {"--database", wire::pathUtf8(run.database), "--parent-locked", run.instanceId};
    const detail::HelperEnd end = detail::runHelperProcess(helper, args, std::chrono::steady_clock::now() + run.timeout);
    if (!end.started) return failure("cannot start " + wire::pathUtf8(helper) + ": " + end.error);
    const std::string said = tail(end.output);
    if (end.timedOut) {
        return failure("nodetool-migrate did not end within " + std::to_string(run.timeout.count()) + " ms and was stopped" +
                       (said.empty() ? std::string() : ": " + said));
    }
    if (end.status != 0) {
        const std::string how = end.status < 0 ? "was ended by a signal" : "exited with " + std::to_string(end.status);
        return failure("nodetool-migrate " + how + (said.empty() ? std::string() : ": " + said));
    }
    return {};
}

} // namespace nodetool::daemon::server
