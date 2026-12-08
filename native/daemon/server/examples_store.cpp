#include "examples_store.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

#include <algorithm>
#include <cctype>
#include <cstdlib>
#include <fstream>
#include <mutex>
#include <system_error>

namespace nodetool::daemon::server::examples {
namespace fs = std::filesystem;

namespace {

constexpr std::uintmax_t kMaxExampleJsonBytes = std::uintmax_t{16} * 1024U * 1024U;
constexpr std::uintmax_t kMaxThumbnailBytes = std::uintmax_t{16} * 1024U * 1024U;
constexpr std::string_view kThumbnailUrlPrefix = "/api/workflows/examples/thumbnails/";

std::string toLowerAscii(std::string_view text) {
    std::string out(text);
    std::ranges::transform(out, out.begin(), [](unsigned char ch) { return static_cast<char>(std::tolower(ch)); });
    return out;
}

bool endsWithInsensitive(std::string_view text, std::string_view suffix) {
    if (text.size() < suffix.size()) return false;
    return toLowerAscii(text.substr(text.size() - suffix.size())) == toLowerAscii(suffix);
}

std::string percentEncodeComponent(std::string_view text) {
    static constexpr char kHex[] = "0123456789ABCDEF";
    std::string out;
    out.reserve(text.size() + 16);
    for (const unsigned char ch : text) {
        const bool unreserved = (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') ||
                                ch == '-' || ch == '_' || ch == '.' || ch == '~';
        if (unreserved) {
            out.push_back(static_cast<char>(ch));
        } else {
            out.push_back('%');
            out.push_back(kHex[(ch >> 4U) & 0x0FU]);
            out.push_back(kHex[ch & 0x0FU]);
        }
    }
    return out;
}

bool isDir(const fs::path& path) {
    std::error_code ec;
    return !path.empty() && fs::is_directory(path, ec);
}

bool isSafeFilename(std::string_view name) {
    if (name.empty() || name == "." || name == "..") return false;
    for (const char ch : name) {
        if (ch == '/' || ch == '\\' || ch == '\0') return false;
    }
    return true;
}

std::optional<nlohmann::json> readJsonFile(const fs::path& path) {
    std::error_code ec;
    const auto size = fs::file_size(path, ec);
    if (ec || size == 0 || size > kMaxExampleJsonBytes) return std::nullopt;
    std::ifstream file(path, std::ios::binary);
    if (!file) return std::nullopt;
    std::string raw(static_cast<std::size_t>(size), '\0');
    file.read(raw.data(), static_cast<std::streamsize>(raw.size()));
    if (!file && file.gcount() <= 0) return std::nullopt;
    raw.resize(static_cast<std::size_t>(file.gcount()));
    nlohmann::json parsed = nlohmann::json::parse(raw, nullptr, false);
    if (!parsed.is_object()) return std::nullopt;
    return parsed;
}

std::string contentTypeForFilename(std::string_view filename) {
    if (endsWithInsensitive(filename, ".jpg") || endsWithInsensitive(filename, ".jpeg")) return "image/jpeg";
    if (endsWithInsensitive(filename, ".png")) return "image/png";
    if (endsWithInsensitive(filename, ".webp")) return "image/webp";
    if (endsWithInsensitive(filename, ".gif")) return "image/gif";
    return "application/octet-stream";
}

std::optional<fs::path> resolveExamplePath(const fs::path& examplesDir, std::string_view exampleRef) {
    std::string ref(exampleRef);
    while (!ref.empty() && std::isspace(static_cast<unsigned char>(ref.front()))) ref.erase(ref.begin());
    while (!ref.empty() && std::isspace(static_cast<unsigned char>(ref.back()))) ref.pop_back();
    if (ref.empty()) return std::nullopt;

    std::error_code ec;
    const fs::path canonicalRoot = fs::weakly_canonical(examplesDir, ec);
    if (ec || canonicalRoot.empty()) return std::nullopt;

    const auto tryDirect = [&](const std::string& name) -> std::optional<fs::path> {
        if (!isSafeFilename(name)) return std::nullopt;
        const fs::path candidate = canonicalRoot / wire::pathFromUtf8(name);
        std::error_code fileEc;
        if (!fs::is_regular_file(candidate, fileEc)) return std::nullopt;
        const fs::path canon = fs::weakly_canonical(candidate, fileEc);
        if (fileEc || canon.parent_path() != canonicalRoot) return std::nullopt;
        return canon;
    };

    if (endsWithInsensitive(ref, ".json")) {
        if (auto found = tryDirect(ref)) return found;
    } else {
        if (auto found = tryDirect(ref + ".json")) return found;
        if (auto found = tryDirect(ref)) return found;
    }

    // Fallback: match parsed "name" or "id" field across JSON files.
    for (const auto& entry : fs::directory_iterator(canonicalRoot, ec)) {
        if (ec) break;
        if (!entry.is_regular_file(ec)) continue;
        const std::string filename = wire::pathUtf8(entry.path().filename());
        if (!endsWithInsensitive(filename, ".json")) continue;
        if (filename == ref || filename == ref + ".json") return entry.path();
        const auto parsed = readJsonFile(entry.path());
        if (!parsed) continue;
        if (const auto name = parsed->find("name"); name != parsed->end() && name->is_string() && *name == ref) {
            return entry.path();
        }
        if (const auto id = parsed->find("id"); id != parsed->end() && id->is_string() && *id == ref) {
            return entry.path();
        }
    }
    return std::nullopt;
}

struct CachedList {
    std::mutex mutex;
    fs::path dir;
    fs::file_time_type mtime{};
    nlohmann::json result;
};

CachedList& cache() {
    static CachedList state;
    return state;
}

} // namespace

fs::path findExamplesDir() {
    if (const char* env = std::getenv("NODETOOL_EXAMPLES_DIR"); env != nullptr && env[0] != '\0') {
        const fs::path explicitDir = wire::pathFromUtf8(env);
        if (isDir(explicitDir)) return explicitDir;
    }
    const fs::path self = transport::selfExecutable();
    if (!self.empty()) {
        const fs::path exeDir = self.parent_path();
        for (const fs::path& candidate : {
                 exeDir / "examples" / "nodetool-base",
                 exeDir / ".." / "Resources" / "examples" / "nodetool-base",
                 exeDir / ".." / "Resources" / "backend" / "examples" / "nodetool-base",
                 exeDir / ".." / "share" / "nodetool" / "examples" / "nodetool-base",
             }) {
            if (isDir(candidate)) {
                std::error_code ec;
                const fs::path canon = fs::weakly_canonical(candidate, ec);
                return ec ? candidate : canon;
            }
        }
        // Walk up from a dev build directory to locate the repository checkout.
        fs::path ancestor = exeDir;
        for (int depth = 0; depth < 6 && !ancestor.empty(); ++depth) {
            const fs::path repoDir = ancestor / "packages" / "base-nodes" / "nodetool" / "examples" / "nodetool-base";
            if (isDir(repoDir)) {
                std::error_code ec;
                const fs::path canon = fs::weakly_canonical(repoDir, ec);
                return ec ? repoDir : canon;
            }
            const fs::path parent = ancestor.parent_path();
            if (parent == ancestor) break;
            ancestor = parent;
        }
    }
    return {};
}

fs::path findAssetsDir(const fs::path& examplesDir) {
    if (examplesDir.empty()) return {};
    const fs::path pkgName = examplesDir.filename();
    const fs::path derived = examplesDir.parent_path().parent_path() / "assets" / pkgName;
    if (isDir(derived)) return derived;
    return {};
}

nlohmann::json listExamples() {
    const fs::path examplesDir = findExamplesDir();
    if (examplesDir.empty()) {
        return nlohmann::json{{"workflows", nlohmann::json::array()}};
    }
    std::error_code ec;
    const auto mtime = fs::last_write_time(examplesDir, ec);
    {
        std::scoped_lock lock(cache().mutex);
        if (cache().dir == examplesDir && !ec && cache().mtime == mtime && cache().result.is_object()) {
            return cache().result;
        }
    }

    const fs::path assetsDir = findAssetsDir(examplesDir);
    const std::string defaultPackage = wire::pathUtf8(examplesDir.filename());
    std::vector<fs::path> files;
    for (const auto& entry : fs::directory_iterator(examplesDir, ec)) {
        if (ec) break;
        if (!entry.is_regular_file(ec)) continue;
        const std::string filename = wire::pathUtf8(entry.path().filename());
        if (endsWithInsensitive(filename, ".json")) {
            files.push_back(entry.path());
        }
    }
    std::ranges::sort(files, [](const fs::path& a, const fs::path& b) {
        return wire::pathUtf8(a.filename()) < wire::pathUtf8(b.filename());
    });

    nlohmann::json workflows = nlohmann::json::array();
    for (const auto& path : files) {
        const auto parsed = readJsonFile(path);
        if (!parsed) continue;
        const std::string filename = wire::pathUtf8(path.filename());
        std::string name;
        if (const auto it = parsed->find("name"); it != parsed->end() && it->is_string() && !it->get_ref<const std::string&>().empty()) {
            name = it->get<std::string>();
        } else {
            name = filename.size() > 5 ? filename.substr(0, filename.size() - 5) : filename;
        }
        std::string description;
        if (const auto it = parsed->find("description"); it != parsed->end() && it->is_string()) {
            description = it->get<std::string>();
        }
        nlohmann::json tags = nlohmann::json::array();
        if (const auto it = parsed->find("tags"); it != parsed->end() && it->is_array()) {
            for (const auto& tag : *it) {
                if (tag.is_string()) tags.push_back(tag);
            }
        }
        std::string packageName = defaultPackage.empty() ? std::string("nodetool-base") : defaultPackage;
        if (const auto it = parsed->find("package_name"); it != parsed->end() && it->is_string() && !it->get_ref<const std::string&>().empty()) {
            packageName = it->get<std::string>();
        }
        nlohmann::json thumbnail = nullptr;
        nlohmann::json thumbnailUrl = nullptr;
        if (!assetsDir.empty()) {
            std::vector<std::string> candidates;
            if (const auto it = parsed->find("thumbnail"); it != parsed->end() && it->is_string() && !it->get_ref<const std::string&>().empty()) {
                candidates.push_back(it->get<std::string>());
            }
            candidates.push_back(name + ".jpg");
            candidates.push_back(name + ".png");
            for (const auto& candidate : candidates) {
                std::error_code thumbEc;
                if (isSafeFilename(candidate) && fs::is_regular_file(assetsDir / wire::pathFromUtf8(candidate), thumbEc)) {
                    thumbnail = candidate;
                    thumbnailUrl = std::string(kThumbnailUrlPrefix) + percentEncodeComponent(candidate);
                    break;
                }
            }
        }
        nlohmann::json runMode = nullptr;
        if (const auto it = parsed->find("run_mode"); it != parsed->end() && it->is_string()) {
            runMode = *it;
        }
        workflows.push_back(nlohmann::json{
            {"id", filename},
            {"access", "public"},
            {"name", name},
            {"description", description},
            {"tags", std::move(tags)},
            {"thumbnail", std::move(thumbnail)},
            {"thumbnail_url", std::move(thumbnailUrl)},
            {"graph", {{"nodes", nlohmann::json::array()}, {"edges", nlohmann::json::array()}}},
            {"package_name", std::move(packageName)},
            {"run_mode", std::move(runMode)},
        });
    }

    nlohmann::json out{{"workflows", std::move(workflows)}};
    if (!ec) {
        std::scoped_lock lock(cache().mutex);
        cache().dir = examplesDir;
        cache().mtime = mtime;
        cache().result = out;
    }
    return out;
}

Result<nlohmann::json> loadExample(std::string_view packageName, std::string_view exampleRef) {
    const fs::path examplesDir = findExamplesDir();
    if (examplesDir.empty()) {
        return Error{Errc::NotFound, "Workflow examples directory was not found", {}};
    }
    const std::string dirPackage = wire::pathUtf8(examplesDir.filename());
    if (!packageName.empty() && !dirPackage.empty() && packageName != dirPackage) {
        // Look for a sibling package directory next to examplesDir.
        const fs::path sibling = examplesDir.parent_path() / wire::pathFromUtf8(std::string(packageName));
        if (isSafeFilename(packageName) && isDir(sibling)) {
            if (const auto path = resolveExamplePath(sibling, exampleRef)) {
                if (auto parsed = readJsonFile(*path)) return std::move(*parsed);
            }
        }
    }
    const auto path = resolveExamplePath(examplesDir, exampleRef);
    if (!path) {
        return Error{Errc::NotFound, "Example workflow not found: " + std::string(exampleRef), std::string(exampleRef)};
    }
    auto parsed = readJsonFile(*path);
    if (!parsed) {
        return Error{Errc::Corrupt, "Example workflow file is not valid JSON: " + std::string(exampleRef), std::string(exampleRef)};
    }
    return std::move(*parsed);
}

Result<ThumbnailData> readThumbnail(std::string_view filename) {
    if (!isSafeFilename(filename)) {
        return Error{Errc::Invalid, "Invalid example thumbnail filename", std::string(filename)};
    }
    const fs::path examplesDir = findExamplesDir();
    const fs::path assetsDir = findAssetsDir(examplesDir);
    if (assetsDir.empty()) {
        return Error{Errc::NotFound, "Example thumbnails directory was not found", {}};
    }
    std::error_code ec;
    const fs::path canonicalRoot = fs::weakly_canonical(assetsDir, ec);
    if (ec || canonicalRoot.empty()) {
        return Error{Errc::NotFound, "Example thumbnails directory was not found", {}};
    }
    const fs::path candidate = canonicalRoot / wire::pathFromUtf8(std::string(filename));
    if (!fs::is_regular_file(candidate, ec)) {
        return Error{Errc::NotFound, "Example thumbnail not found", std::string(filename)};
    }
    const fs::path canon = fs::weakly_canonical(candidate, ec);
    if (ec || canon.parent_path() != canonicalRoot) {
        return Error{Errc::NotGranted, "Example thumbnail path escapes assets directory", std::string(filename)};
    }
    const auto size = fs::file_size(canon, ec);
    if (ec || size > kMaxThumbnailBytes) {
        return Error{Errc::Invalid, "Example thumbnail exceeds size limit", std::string(filename)};
    }
    std::ifstream file(canon, std::ios::binary);
    if (!file) {
        return Error{Errc::Internal, "Could not open example thumbnail", std::string(filename)};
    }
    std::vector<std::byte> bytes(static_cast<std::size_t>(size));
    if (size > 0) {
        file.read(reinterpret_cast<char*>(bytes.data()), static_cast<std::streamsize>(bytes.size()));
        if (!file && file.gcount() <= 0) {
            return Error{Errc::Internal, "Could not read example thumbnail", std::string(filename)};
        }
        bytes.resize(static_cast<std::size_t>(file.gcount()));
    }
    return ThumbnailData{std::move(bytes), contentTypeForFilename(filename)};
}

} // namespace nodetool::daemon::server::examples
