#include "local_folder.h"

#include <algorithm>
#include <array>
#include <cctype>
#include <chrono>
#include <cstdio>
#include <ctime>
#include <fstream>
#include <iterator>
#include <optional>

namespace nodetool::files {

namespace {

namespace fs = std::filesystem;

// RESERVED_WORKSPACE_DIR, compared without case as isReservedWorkspaceName does.
constexpr std::string_view kReserved = ".nodetool";
// The modified_at of a directory: new Date(0).toISOString().
constexpr std::string_view kEpoch = "1970-01-01T00:00:00.000Z";

std::string lower(std::string text) {
    std::transform(text.begin(), text.end(), text.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return text;
}

bool reservedName(std::string_view name) { return lower(std::string(name)) == kReserved; }

std::vector<std::string> segmentsOf(const std::string& key) {
    std::vector<std::string> out;
    std::size_t start = 0;
    while (start <= key.size()) {
        const auto slash = key.find('/', start);
        const auto end = slash == std::string::npos ? key.size() : slash;
        if (end > start) out.push_back(key.substr(start, end - start));
        if (slash == std::string::npos) break;
        start = slash + 1;
    }
    return out;
}

bool reservedKey(const std::string& key) {
    const auto segments = segmentsOf(key);
    return std::any_of(segments.begin(), segments.end(), [](const std::string& segment) { return reservedName(segment); });
}

Error traversal() { return Error{Errc::NotGranted, "Path traversal not allowed", {}}; }

Error reservedPath(const std::string& path) {
    return Error{Errc::NotGranted,
                 "Path '" + path + "' is inside .nodetool/, which NodeTool reserves for its own files. Choose another folder.", path};
}

Error nestedPath(const std::string& path) {
    return Error{Errc::NotGranted,
                 "Path '" + path + "' is in the folder of another project inside this one. Its files belong to that project. "
                 "Open that project to use them.",
                 path};
}

// normalizeKey of storage-workspace.ts: "." and empty segments go, ".." climbs
// and may not leave the root.
Result<std::string> normalizeKey(const std::string& path) {
    std::string slashed = path;
    std::replace(slashed.begin(), slashed.end(), '\\', '/');
    std::vector<std::string> segments;
    for (auto& segment : segmentsOf(slashed)) {
        if (segment == ".") continue;
        if (segment == "..") {
            if (segments.empty()) return traversal();
            segments.pop_back();
            continue;
        }
        segments.push_back(std::move(segment));
    }
    std::string key;
    for (const auto& segment : segments) key += (key.empty() ? "" : "/") + segment;
    return key;
}

bool hasMark(const fs::path& directory) {
    std::error_code error;
    return fs::is_directory(directory / std::string(kReserved), error);
}

// The key of `target` under `root`, or nullopt when it is not under it.
std::optional<std::string> keyUnder(const fs::path& root, const fs::path& target) {
    const fs::path relative = target.lexically_relative(root);
    if (relative.empty()) return std::nullopt;
    const std::string key = utf8Of(relative.generic_string() == "." ? fs::path() : relative);
    if (key == ".." || key.starts_with("../")) return std::nullopt;
    return key;
}

std::string isoOf(fs::file_time_type time) {
    using namespace std::chrono;
    // file_clock has no portable to_sys before C++20 libraries catch up: shift by the clocks' offset now.
    const auto system = time_point_cast<milliseconds>(time - fs::file_time_type::clock::now() + system_clock::now());
    const auto millis = system.time_since_epoch().count();
    const std::time_t seconds = static_cast<std::time_t>(millis >= 0 ? millis / 1000 : (millis - 999) / 1000);
    const auto rest = static_cast<int>(millis - static_cast<long long>(seconds) * 1000);
    std::tm utc{};
#if defined(_WIN32)
    gmtime_s(&utc, &seconds);
#else
    gmtime_r(&seconds, &utc);
#endif
    std::array<char, 32> text{};
    const auto length = std::strftime(text.data(), text.size(), "%Y-%m-%dT%H:%M:%S", &utc);
    std::array<char, 8> fraction{};
    (void)std::snprintf(fraction.data(), fraction.size(), ".%03dZ", rest);
    return std::string(text.data(), length) + fraction.data();
}

}  // namespace

fs::path pathOf(const std::string& utf8) { return fs::path(std::u8string(utf8.begin(), utf8.end())); }

std::string utf8Of(const fs::path& path) {
    const auto text = path.generic_u8string();
    return {text.begin(), text.end()};
}

LocalFolder::LocalFolder(fs::path root, const std::vector<std::string>& others) : m_root(std::move(root)) {
    const fs::path base = m_root.lexically_normal();
    std::error_code error;
    const fs::path realBase = fs::weakly_canonical(m_root, error);
    for (const auto& other : others) {
        if (other.empty()) continue;
        const fs::path otherPath = pathOf(other);
        if (const auto key = keyUnder(base, otherPath.lexically_normal()); key && !key->empty()) {
            m_declared.insert(lower(*key));
        }
        if (!error) {
            std::error_code otherError;
            const fs::path realOther = fs::weakly_canonical(otherPath, otherError);
            if (!otherError) {
                if (const auto key = keyUnder(realBase, realOther); key && !key->empty()) {
                    m_declared.insert(lower(*key));
                }
            }
        }
    }
}

bool LocalFolder::nestedIn(const fs::path& root, const std::string& key) const {
    if (key.empty()) return false;
    // The folder covers its own directory and everything in it.
    std::string prefix;
    for (const auto& segment : segmentsOf(key)) {
        prefix += (prefix.empty() ? "" : "/") + segment;
        if (m_declared.contains(lower(prefix)) || hasMark(root / pathOf(prefix))) return true;
    }
    return false;
}

bool LocalFolder::nested(const std::string& key) const { return nestedIn(m_root, key); }

bool LocalFolder::contained(const fs::path& target) const {
    std::error_code error;
    const fs::path realRoot = fs::weakly_canonical(m_root, error);
    if (error) return false;
    const fs::path real = fs::weakly_canonical(target, error);
    if (error) return false;
    return keyUnder(realRoot, real).has_value();
}

Result<std::string> LocalFolder::checkedKey(const std::string& path) const {
    if (!path.empty() && (path.front() == '/' || path.front() == '\\')) {
        return Error{Errc::Invalid, "Absolute paths not allowed, use relative paths", path};
    }
    auto normalized = normalizeKey(path);
    if (!normalized) return normalized;
    const std::string key = std::move(normalized).value();
    if (reservedKey(key)) return reservedPath(path);
    if (key.empty()) return key;
    const fs::path target = m_root / pathOf(key);
    if (!contained(target)) return traversal();
    // Judged as written and as it really is: a link can point at another project's folder.
    std::error_code error;
    const fs::path realRoot = fs::weakly_canonical(m_root, error);
    const auto realKey = error ? std::nullopt : keyUnder(realRoot, fs::weakly_canonical(target, error));
    if (realKey && *realKey != key && reservedKey(*realKey)) return reservedPath(path);
    if (nested(key)) return nestedPath(path);
    if (realKey && *realKey != key && !realKey->empty()) {
        if (nestedIn(realRoot, *realKey)) return nestedPath(path);
    }
    return key;
}

Result<std::vector<FileEntry>> LocalFolder::list(const std::string& path) const {
    auto checked = checkedKey(path);
    if (!checked) return checked.error();
    const std::string& key = checked.value();
    const fs::path directory = key.empty() ? m_root : m_root / pathOf(key);
    std::error_code error;
    std::vector<FileEntry> out;
    if (!fs::exists(directory, error)) {
        // The server makes the root on first use. A read-only listing answers it empty.
        if (key.empty()) return out;
        return Error{Errc::NotFound, "Directory not found", path};
    }
    if (!fs::is_directory(directory, error)) return out;
    fs::directory_iterator it(directory, error);
    if (error) return Error{Errc::NotFound, "Directory not found", path};
    for (; it != fs::directory_iterator(); it.increment(error)) {
        if (error) return Error{Errc::NotFound, "Directory not found", path};
        const std::string name = utf8Of(it->path().filename());
        if (reservedName(name)) continue;
        const std::string childKey = key.empty() ? name : key + "/" + name;
        std::error_code status;
        const auto type = it->symlink_status(status);
        // A symbolic link is neither a file nor a directory of the listing (Dirent of readdir).
        if (status || fs::is_symlink(type)) continue;
        if (fs::is_directory(type)) {
            if (m_declared.contains(lower(childKey)) || hasMark(it->path())) continue;
            out.push_back(FileEntry{name, childKey, 0, true, std::string(kEpoch)});
        } else if (fs::is_regular_file(type)) {
            const auto size = it->file_size(status);
            if (status) continue;
            const auto modified = it->last_write_time(status);
            if (status) continue;
            out.push_back(FileEntry{name, childKey, static_cast<std::int64_t>(size), false, isoOf(modified)});
        }
    }
    std::sort(out.begin(), out.end(), [](const FileEntry& a, const FileEntry& b) { return a.path < b.path; });
    return out;
}

Result<std::string> LocalFolder::readText(const std::string& path) const {
    auto checked = checkedKey(path);
    if (!checked) return checked.error();
    if (checked.value().empty()) return Error{Errc::Invalid, "Not a file", path};
    const fs::path file = m_root / pathOf(checked.value());
    std::error_code error;
    if (!fs::is_regular_file(file, error)) return Error{Errc::NotFound, "File not found", path};
    const auto size = fs::file_size(file, error);
    if (error) return Error{Errc::NotFound, "File not found", path};
    if (size > static_cast<std::uintmax_t>(kMaxTextFileBytes)) return Error{Errc::Invalid, "File too large", path};
    std::ifstream stream(file, std::ios::binary);
    if (!stream) return Error{Errc::NotFound, "File not found", path};
    return std::string(std::istreambuf_iterator<char>(stream), std::istreambuf_iterator<char>());
}

}  // namespace nodetool::files
