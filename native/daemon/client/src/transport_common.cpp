#include "transport_platform.h"

#include <chrono>
#include <random>
#include <system_error>

// The parts of the transport that are the same on every platform.
namespace nodetool::daemon::transport {
namespace fs = std::filesystem;

Result<Endpoint> endpointFor(const fs::path& database) {
    if (database.empty() || !database.has_filename()) {
        return Error{Errc::Invalid, "the database path names no file", "database"};
    }
    std::error_code ec;
    const fs::path absolute = fs::absolute(database, ec);
    if (ec) return Error{Errc::Invalid, "cannot resolve " + wire::pathUtf8(database) + ": " + ec.message(), "database"};
    Endpoint out;
    auto identity = wire::readFolderIdentity(absolute.parent_path());
    if (!identity) return identity.error();
    out.identity = identity.value();
    out.dbDir = fs::canonical(absolute.parent_path(), ec);
    if (ec) {
        return Error{Errc::Invalid, "cannot resolve " + wire::pathUtf8(absolute.parent_path()) + ": " + ec.message(), "database"};
    }
    out.fileName = wire::pathUtf8(absolute.filename());
    out.database = out.dbDir / absolute.filename();
    auto rule = wire::caseRuleFor(out.dbDir);
    if (!rule) return rule.error();
    out.caseRule = rule.value();
    if (auto address = detail::fillEndpointAddress(out); !address) return address.error();
    return out;
}

bool namesDatabase(const Endpoint& endpoint, const fs::path& path) {
    if (path.empty() || !path.has_filename()) return false;
    std::error_code ec;
    const fs::path absolute = fs::absolute(path, ec);
    if (ec) return false;
    const auto folder = wire::existingFolderIdentity(absolute.parent_path());
    if (!folder) return false;
    return wire::sameDatabase(endpoint.identity, endpoint.fileName, *folder, wire::pathUtf8(absolute.filename()),
                              endpoint.caseRule);
}

std::string randomHex32() {
    std::random_device device;
    static constexpr std::string_view kHex = "0123456789abcdef";
    std::string out;
    out.reserve(32);
    for (int i = 0; i < 4; ++i) {
        std::uint32_t word = device();
        for (int j = 0; j < 8; ++j) {
            out.push_back(kHex[word & 0xFU]);
            word >>= 4U;
        }
    }
    return out;
}

std::int64_t nowMs() noexcept {
    return std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::system_clock::now().time_since_epoch())
        .count();
}

} // namespace nodetool::daemon::transport
