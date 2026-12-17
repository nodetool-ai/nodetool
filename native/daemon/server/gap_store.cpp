#include "gap_store.h"

#include "asset_manage.h"
#include "gap_files.h"
#include "gap_names.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"

#include <sqlite3.h>

#include <algorithm>
#include <array>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>
#include <deque>
#include <fstream>
#include <map>
#include <mutex>
#include <set>
#include <sstream>
#include <thread>
#include <utility>


namespace nodetool::daemon::server {
namespace {

namespace fs = std::filesystem;
using Json = nlohmann::json;
// Asset metadata keeps its key order, as JSON.stringify of the server keeps it.
using Ordered = nlohmann::ordered_json;
using wire::ErrorCode;
using wire::WireError;

constexpr std::string_view kStagingDir = ".nodetool/staging";
constexpr std::string_view kImportedDir = "Imported";
constexpr std::size_t kPartialHashSpan = std::size_t{1024} * 1024;
constexpr int kMaxFileSuffix = 100000;
constexpr int kMaxFolderSuffix = 1000;

// ---- small values ----------------------------------------------------------

struct Refusal : std::exception {
    WireError error;
    explicit Refusal(WireError err) : error(std::move(err)) {}
    const char* what() const noexcept override { return error.message.c_str(); }
};

Refusal refuse(ErrorCode code, std::string message, Json data = nullptr) {
    return Refusal(WireError::make(code, std::move(message), std::move(data)));
}

// The `scope` input of an operation (5.4), as parseProjectScope of
// document-services reads it. No field: no limit. A value.
struct Limit {
    bool all = true;
    bool valid = true;
    std::vector<std::string> projects;

    static Limit of(const Json& params) {
        Limit limit;
        if (!params.is_object() || !params.contains("scope")) return limit;
        const Json projects = params["scope"].is_object() ? params["scope"].value("projects", Json()) : Json();
        if (projects.is_string() && projects.get<std::string>() == "*") return limit;
        limit.all = false;
        limit.valid = projects.is_array();
        if (limit.valid) {
            for (const auto& id : projects) {
                if (id.is_string()) limit.projects.push_back(id.get<std::string>());
                else limit.valid = false;
            }
        }
        return limit;
    }
    // By the id a read answers: a loose row is in its owner's Personal project (scopeCovers).
    bool covers(const std::string& userId, const std::string& projectId) const {
        if (all) return true;
        if (!valid) return false;
        const std::string answered = projectId.empty() || projectId == "default" ? "personal:" + userId : projectId;
        return std::find(projects.begin(), projects.end(), answered) != projects.end();
    }
};

Refusal outsideScope(const std::string& what) {
    return refuse(ErrorCode::GrantDenied, what + " is in a project outside the granted scope");
}

std::string stringOf(const Json& object, const char* key) {
    if (!object.is_object()) return {};
    const auto it = object.find(key);
    return it != object.end() && it->is_string() ? it->get<std::string>() : std::string();
}

// new Date().toISOString() of `ms` since the epoch.
std::string isoOf(std::int64_t ms) {
    using namespace std::chrono;
    const sys_time<milliseconds> at{milliseconds(ms)};
    const auto day = floor<days>(at);
    const year_month_day date{day};
    const hh_mm_ss<milliseconds> time{at - day};
    std::array<char, 40> text{};
    (void)std::snprintf(text.data(), text.size(), "%04d-%02u-%02uT%02d:%02d:%02d.%03dZ", static_cast<int>(date.year()),
                        static_cast<unsigned>(date.month()), static_cast<unsigned>(date.day()), static_cast<int>(time.hours().count()),
                        static_cast<int>(time.minutes().count()), static_cast<int>(time.seconds().count()),
                        static_cast<int>(time.subseconds().count()));
    return text.data();
}

// Milliseconds of an ISO time of the shape isoOf writes, or -1.
std::int64_t msOfIso(const std::string& text) {
    using namespace std::chrono;
    int y = 0;
    unsigned mo = 0;
    unsigned d = 0;
    int h = 0;
    int mi = 0;
    int sec = 0;
    int millis = 0;
    // NOLINTNEXTLINE(cert-err34-c,bugprone-unchecked-string-to-number-conversion): the count of converted fields is checked
    if (std::sscanf(text.c_str(), "%4d-%2u-%2uT%2d:%2d:%2d.%3dZ", &y, &mo, &d, &h, &mi, &sec, &millis) != 7) return -1;
    const year_month_day date{year(y), month(mo), day(d)};
    if (!date.ok()) return -1;
    const sys_time<milliseconds> at = sys_time<milliseconds>{sys_days(date)} + hours(h) + minutes(mi) + seconds(sec) + milliseconds(millis);
    return at.time_since_epoch().count();
}

std::string nowIso() { return isoOf(transport::nowMs()); }

// A revision that is later than `previous`, as nextUpdatedAtAfter of the models.
std::string nextIsoAfter(const std::string& previous) {
    const std::int64_t now = transport::nowMs();
    const std::int64_t before = msOfIso(previous);
    return isoOf(before >= 0 && now <= before ? before + 1 : now);
}

// ---- SHA-256 over a stream -------------------------------------------------

// FIPS 180-4. One owning thread.
class Sha256 {
public:
    void update(const void* data, std::size_t size) {
        const auto* bytes = static_cast<const std::uint8_t*>(data);
        m_total += size;
        while (size > 0) {
            const std::size_t take = std::min(size, m_block.size() - m_fill);
            std::memcpy(m_block.data() + m_fill, bytes, take);
            m_fill += take;
            bytes += take;
            size -= take;
            if (m_fill == m_block.size()) {
                compress();
                m_fill = 0;
            }
        }
    }
    std::string hex() {
        const std::uint64_t bits = m_total * 8U;
        const std::uint8_t one = 0x80;
        update(&one, 1);
        const std::uint8_t zero = 0;
        while (m_fill != 56) update(&zero, 1);
        std::array<std::uint8_t, 8> length{};
        for (std::size_t i = 0; i < 8; ++i) length.at(i) = static_cast<std::uint8_t>(bits >> (56U - 8U * i));
        update(length.data(), length.size());
        static constexpr std::string_view kDigits = "0123456789abcdef";
        std::string out;
        for (const std::uint32_t word : m_state) {
            for (int shift = 28; shift >= 0; shift -= 4) out.push_back(kDigits.at((word >> static_cast<unsigned>(shift)) & 0xFU));
        }
        return out;
    }

private:
    static std::uint32_t rotr(std::uint32_t value, unsigned by) noexcept { return (value >> by) | (value << (32U - by)); }
    void compress() {
        static constexpr std::array<std::uint32_t, 64> kRound{
            0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98,
            0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
            0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8,
            0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
            0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819,
            0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
            0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
            0xc67178f2};
        std::array<std::uint32_t, 64> w{};
        for (std::size_t i = 0; i < 16; ++i) {
            w.at(i) = (static_cast<std::uint32_t>(m_block.at(4 * i)) << 24U) | (static_cast<std::uint32_t>(m_block.at(4 * i + 1)) << 16U) |
                      (static_cast<std::uint32_t>(m_block.at(4 * i + 2)) << 8U) | static_cast<std::uint32_t>(m_block.at(4 * i + 3));
        }
        for (std::size_t i = 16; i < 64; ++i) {
            const std::uint32_t s0 = rotr(w.at(i - 15), 7) ^ rotr(w.at(i - 15), 18) ^ (w.at(i - 15) >> 3U);
            const std::uint32_t s1 = rotr(w.at(i - 2), 17) ^ rotr(w.at(i - 2), 19) ^ (w.at(i - 2) >> 10U);
            w.at(i) = w.at(i - 16) + s0 + w.at(i - 7) + s1;
        }
        std::array<std::uint32_t, 8> v = m_state;
        for (std::size_t i = 0; i < 64; ++i) {
            const std::uint32_t s1 = rotr(v[4], 6) ^ rotr(v[4], 11) ^ rotr(v[4], 25);
            const std::uint32_t ch = (v[4] & v[5]) ^ (~v[4] & v[6]);
            const std::uint32_t t1 = v[7] + s1 + ch + kRound.at(i) + w.at(i);
            const std::uint32_t s0 = rotr(v[0], 2) ^ rotr(v[0], 13) ^ rotr(v[0], 22);
            const std::uint32_t maj = (v[0] & v[1]) ^ (v[0] & v[2]) ^ (v[1] & v[2]);
            const std::uint32_t t2 = s0 + maj;
            v = {t1 + t2, v[0], v[1], v[2], v[3] + t1, v[4], v[5], v[6]};
        }
        for (std::size_t i = 0; i < 8; ++i) m_state.at(i) += v.at(i);
    }

    std::array<std::uint32_t, 8> m_state{0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
                                         0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19};
    std::array<std::uint8_t, 64> m_block{};
    std::size_t m_fill = 0;
    std::uint64_t m_total = 0;
};

// ---- files -----------------------------------------------------------------

using gapfiles::FileFacts;
using gapfiles::factsOf;
using gapfiles::Created;
using gapfiles::Renamed;

struct Hashes {
    std::string full;     // SHA-256 of every byte
    std::string partial;  // partialContentHash of asset-services
};

// One pass over the file: the full hash, and the hash of the first and last
// span plus ":<size>" (packages/asset-services/src/project-asset-file.ts).
std::optional<Hashes> hashesOf(const fs::path& path, std::uint64_t size) {
    const std::uint64_t headEnd = std::min<std::uint64_t>(size, kPartialHashSpan);
    const std::uint64_t tailStart = std::max<std::uint64_t>(headEnd, size > kPartialHashSpan ? size - kPartialHashSpan : 0);
    Sha256 full;
    Sha256 partial;
    std::uint64_t offset = 0;
    const bool whole = gapfiles::readChunks(path, [&](const char* data, std::size_t count) {
        full.update(data, count);
        // The part of this chunk inside [0, headEnd) and inside [tailStart, size).
        const std::uint64_t end = offset + count;
        if (offset < headEnd) partial.update(data, std::min(end, headEnd) - offset);
        if (end > tailStart && tailStart < size) {
            const std::uint64_t from = std::max(offset, tailStart);
            partial.update(data + (from - offset), end - from);
        }
        offset = end;
    });
    if (!whole || offset != size) return std::nullopt;
    const std::string suffix = ":" + std::to_string(size);
    partial.update(suffix.data(), suffix.size());
    return Hashes{full.hex(), partial.hex()};
}

bool writeFileAtomic(const fs::path& path, const std::string& text) { return gapfiles::writeFileAtomic(path, text); }

// The exclusive rename of 4.8, or `Refused` for the test hook of the copy path.
Renamed renameExclusive(const fs::path& from, const fs::path& to, bool refuseForTest) {
    return refuseForTest ? Renamed::Refused : gapfiles::renameExclusive(from, to);
}

// ---- names, as packages/asset-services and packages/protocol build them ----

std::string lower(std::string text) {
    std::transform(text.begin(), text.end(), text.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
    return text;
}

std::string_view extensionOfType(std::string_view contentType) noexcept {
    static constexpr std::array<std::pair<std::string_view, std::string_view>, 44> kExtensions{{
        {"image/jpeg", "jpg"}, {"image/png", "png"}, {"image/gif", "gif"}, {"image/svg+xml", "svg"},
        {"image/webp", "webp"}, {"image/tiff", "tiff"}, {"image/bmp", "bmp"}, {"text/plain", "txt"},
        {"text/csv", "csv"}, {"text/markdown", "md"}, {"text/html", "html"}, {"application/json", "json"},
        {"application/pdf", "pdf"}, {"application/zip", "zip"}, {"audio/mpeg", "mp3"}, {"audio/mp3", "mp3"},
        {"audio/x-mpeg", "mp3"}, {"audio/wav", "wav"}, {"audio/x-wav", "wav"}, {"audio/vnd.wave", "wav"},
        {"audio/wave", "wav"}, {"audio/aiff", "aiff"}, {"audio/x-aiff", "aiff"}, {"audio/ogg", "ogg"},
        {"audio/opus", "opus"}, {"audio/x-opus+ogg", "opus"}, {"audio/aac", "aac"}, {"audio/x-aac", "aac"},
        {"audio/flac", "flac"}, {"audio/x-flac", "flac"}, {"audio/mp4", "m4a"}, {"audio/m4a", "m4a"},
        {"audio/x-m4a", "m4a"}, {"audio/mp4a-latm", "m4a"}, {"audio/webm", "webm"}, {"video/mp4", "mp4"},
        {"video/mpeg", "mpeg"}, {"video/quicktime", "mov"}, {"video/x-msvideo", "avi"}, {"video/webm", "webm"},
        {"model/gltf-binary", "glb"}, {"model/gltf+json", "gltf"}, {"font/ttf", "ttf"}, {"font/otf", "otf"}}};
    std::string_view base = contentType;
    if (const std::size_t semi = base.find(';'); semi != std::string_view::npos) base.remove_suffix(base.size() - semi);
    while (!base.empty() && (base.front() == ' ' || base.front() == '\t')) base.remove_prefix(1);
    while (!base.empty() && (base.back() == ' ' || base.back() == '\t')) base.remove_suffix(1);
    for (const auto& [type, extension] : kExtensions) {
        if (type.size() != base.size()) continue;
        bool equal = true;
        for (std::size_t i = 0; i < type.size(); ++i) {
            if (static_cast<char>(std::tolower(static_cast<unsigned char>(base[i]))) != type[i]) {
                equal = false;
                break;
            }
        }
        if (equal) return extension;
    }
    return {};
}

// normalizeAssetContentType of asset-paths.ts.
std::string normalizeContentType(const std::string& contentType, const std::string& fileName) {
    static constexpr std::array<std::pair<std::string_view, std::string_view>, 22> kInferred{{
        {"mp3", "audio/mpeg"}, {"wav", "audio/wav"}, {"aif", "audio/aiff"}, {"aiff", "audio/aiff"},
        {"ogg", "audio/ogg"}, {"opus", "audio/opus"}, {"flac", "audio/x-flac"}, {"m4a", "audio/x-m4a"},
        {"aac", "audio/aac"}, {"mp4", "video/mp4"}, {"webm", "video/webm"}, {"mov", "video/quicktime"},
        {"avi", "video/x-msvideo"}, {"mpeg", "video/mpeg"}, {"png", "image/png"}, {"jpg", "image/jpeg"},
        {"jpeg", "image/jpeg"}, {"webp", "image/webp"}, {"gif", "image/gif"}, {"glb", "model/gltf-binary"},
        {"gltf", "model/gltf+json"}, {"svg", "image/svg+xml"}}};
    if (!extensionOfType(contentType).empty()) return contentType;
    if (contentType.empty() || contentType == "application/octet-stream") {
        const std::size_t slash = fileName.find_last_of("/\\");
        const std::string base = slash == std::string::npos ? fileName : fileName.substr(slash + 1);
        const std::size_t dot = base.rfind('.');
        if (dot != std::string::npos && dot > 0 && dot + 1 < base.size()) {
            const std::string extension = lower(base.substr(dot + 1));
            for (const auto& [name, type] : kInferred) if (name == extension) return std::string(type);
        }
    }
    return contentType.empty() ? "application/octet-stream" : contentType;
}

std::string fileExtension(const std::string& contentType) {
    const std::string_view known = extensionOfType(contentType);
    return known.empty() ? "bin" : std::string(known);
}

// The UTF-8 sequences of `text`, one per code point.
std::vector<std::string> codePoints(const std::string& text) {
    std::vector<std::string> out;
    for (std::size_t i = 0; i < text.size();) {
        const auto lead = static_cast<unsigned char>(text[i]);
        std::size_t length = lead < 0x80 ? 1 : lead < 0xE0 ? 2 : lead < 0xF0 ? 3 : 4;
        length = std::min(length, text.size() - i);
        out.push_back(text.substr(i, length));
        i += length;
    }
    return out;
}

bool isSpace(char c) noexcept { return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f' || c == '\v'; }

// Control characters and the characters Windows refuses become spaces.
std::string withoutRefused(const std::string& name) {
    std::string out = name;
    for (char& c : out) {
        const auto byte = static_cast<unsigned char>(c);
        if (byte < 0x20 || byte == 0x7F || std::string_view("<>:\"/\\|?*").find(c) != std::string_view::npos) c = ' ';
    }
    return out;
}

std::string trimmed(const std::string& text) {
    std::size_t begin = 0;
    std::size_t end = text.size();
    while (begin < end && isSpace(text[begin])) ++begin;
    while (end > begin && isSpace(text[end - 1])) --end;
    return text.substr(begin, end - begin);
}

bool windowsReserved(const std::string& head) {
    const std::string name = lower(head);
    if (name == "con" || name == "prn" || name == "aux" || name == "nul") return true;
    return name.size() == 4 && (name.starts_with("com") || name.starts_with("lpt")) && name[3] >= '0' && name[3] <= '9';
}

// projectAssetFileStem of project-asset.ts. It does not apply NFC, which a
// name that is not ASCII can need.
std::string fileStem(const std::string& name, const std::string& contentType) {
    const std::string extension = fileExtension(contentType);
    std::string cleaned = trimmed(withoutRefused(name));
    const std::size_t dot = cleaned.rfind('.');
    if (dot != std::string::npos && dot > 0) {
        const std::string carried = lower(cleaned.substr(dot + 1));
        const std::string carriedType = normalizeContentType("", cleaned);
        if (carried == extension || (carriedType != "application/octet-stream" && fileExtension(carriedType) == extension)) {
            cleaned.resize(dot);
        }
    }
    // Each run of whitespace becomes one dash.
    std::string dashed;
    for (std::size_t i = 0; i < cleaned.size(); ++i) {
        if (!isSpace(cleaned[i])) dashed.push_back(cleaned[i]);
        else if (dashed.empty() || dashed.back() != '\x01') dashed.push_back('\x01');
    }
    std::replace(dashed.begin(), dashed.end(), '\x01', '-');
    std::size_t lead = 0;
    while (lead < dashed.size() && (dashed[lead] == '.' || dashed[lead] == '-')) ++lead;
    std::string stem;
    const auto points = codePoints(dashed.substr(lead));
    for (std::size_t i = 0; i < points.size() && i < 100; ++i) stem += points[i];
    while (!stem.empty() && (stem.back() == '.' || stem.back() == '-')) stem.pop_back();
    if (stem.empty()) return "asset";
    const std::size_t firstDot = stem.find('.');
    const std::string head = firstDot == std::string::npos ? stem : stem.substr(0, firstDot);
    return windowsReserved(head) ? head + "-file" + stem.substr(head.size()) : stem;
}

// projectFolderName of packages/execution/src/service/project-folder.ts, without NFC.
std::string folderNameOf(const std::string& name) {
    std::string spaced;
    for (const char c : withoutRefused(name)) {
        if (!isSpace(c)) spaced.push_back(c);
        else if (spaced.empty() || spaced.back() != ' ') spaced.push_back(' ');
    }
    spaced = trimmed(spaced);
    std::size_t lead = 0;
    while (lead < spaced.size() && spaced[lead] == '.') ++lead;
    std::string limited;
    const auto points = codePoints(spaced.substr(lead));
    for (std::size_t i = 0; i < points.size() && i < 100; ++i) limited += points[i];
    while (!limited.empty() && (limited.back() == '.' || limited.back() == ' ')) limited.pop_back();
    limited = trimmed(limited);
    if (limited.empty()) return "Untitled project";
    const std::size_t dot = limited.find('.');
    return windowsReserved(dot == std::string::npos ? limited : limited.substr(0, dot)) ? limited + " project" : limited;
}

// ---- SQLite ----------------------------------------------------------------

struct DbClose {
    void operator()(sqlite3* db) const noexcept { (void)sqlite3_close(db); }
};
using Db = std::unique_ptr<sqlite3, DbClose>;

// One prepared statement (rule 6). Worker thread only.
class Statement {
public:
    Statement(sqlite3* db, const char* sql) {
        if (sqlite3_prepare_v2(db, sql, -1, &m_raw, nullptr) != SQLITE_OK) {
            m_error = sqlite3_errmsg(db);
            m_raw = nullptr;
        }
    }
    Statement(const Statement&) = delete;
    Statement& operator=(const Statement&) = delete;
    ~Statement() { (void)sqlite3_finalize(m_raw); }

    Statement& text(const std::string& value) {
        if (m_raw != nullptr) (void)sqlite3_bind_text(m_raw, ++m_index, value.c_str(), static_cast<int>(value.size()), SQLITE_TRANSIENT);
        return *this;
    }
    Statement& textOrNull(const std::optional<std::string>& value) {
        if (value) return text(*value);
        if (m_raw != nullptr) (void)sqlite3_bind_null(m_raw, ++m_index);
        return *this;
    }
    Statement& integer(std::int64_t value) {
        if (m_raw != nullptr) (void)sqlite3_bind_int64(m_raw, ++m_index, value);
        return *this;
    }
    Statement& realOrNull(const std::optional<double>& value) {
        if (m_raw != nullptr) {
            if (value) (void)sqlite3_bind_double(m_raw, ++m_index, *value);
            else (void)sqlite3_bind_null(m_raw, ++m_index);
        }
        return *this;
    }
    // SQLITE_ROW, SQLITE_DONE or an error code.
    int step() { return m_raw == nullptr ? SQLITE_ERROR : sqlite3_step(m_raw); }
    bool row() { return step() == SQLITE_ROW; }
    bool done() { return step() == SQLITE_DONE; }
    std::optional<std::string> column(int index) const {
        if (sqlite3_column_type(m_raw, index) == SQLITE_NULL) return std::nullopt;
        const auto* value = sqlite3_column_text(m_raw, index);
        // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): SQLite text is UTF-8 bytes
        return std::string(reinterpret_cast<const char*>(value), static_cast<std::size_t>(sqlite3_column_bytes(m_raw, index)));
    }
    std::string columnText(int index) const { return column(index).value_or(std::string()); }

private:
    sqlite3_stmt* m_raw = nullptr;
    int m_index = 0;
    std::string m_error;
};

bool exec(sqlite3* db, const char* sql) { return sqlite3_exec(db, sql, nullptr, nullptr, nullptr) == SQLITE_OK; }

// One write transaction. Rolls back unless commit() ran.
class Transaction {
public:
    explicit Transaction(sqlite3* db) : m_db(db), m_open(exec(db, "BEGIN IMMEDIATE")) {}
    Transaction(const Transaction&) = delete;
    Transaction& operator=(const Transaction&) = delete;
    ~Transaction() {
        if (m_open) (void)exec(m_db, "ROLLBACK");
    }
    bool open() const noexcept { return m_open; }
    bool commit() {
        if (!m_open) return false;
        m_open = false;
        if (exec(m_db, "COMMIT")) return true;
        (void)exec(m_db, "ROLLBACK");
        return false;
    }

private:
    sqlite3* m_db;
    bool m_open;
};

struct AssetRow {
    std::string id;
    std::string projectId;
    std::string name;
    std::string contentType;
    std::optional<std::string> metadata;
    std::optional<std::string> workspacePath;
    std::optional<std::string> externalPath;
    std::string updatedAt;
};

bool isShortPrefix12(std::string_view id) noexcept {
    if (id.size() != 12) return false;
    return std::all_of(id.begin(), id.end(), [](unsigned char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'); });
}

std::optional<AssetRow> findAsset(sqlite3* db, const std::string& userId, const std::string& id) {
    Statement query(db, "SELECT id, project_id, name, content_type, metadata, workspace_path, external_path, updated_at "
                        "FROM nodetool_assets WHERE id = ? AND user_id = ?");
    if (query.text(id).text(userId).row()) {
        return AssetRow{query.columnText(0), query.columnText(1), query.columnText(2), query.columnText(3),
                        query.column(4), query.column(5), query.column(6), query.columnText(7)};
    }
    if (!isShortPrefix12(id)) return std::nullopt;
    std::string upper = id;
    upper.back() = static_cast<char>(upper.back() + 1);
    Statement prefix(db, "SELECT id, project_id, name, content_type, metadata, workspace_path, external_path, updated_at "
                         "FROM nodetool_assets WHERE user_id = ? AND id >= ? AND id < ? LIMIT 2");
    prefix.text(userId).text(id).text(upper);
    if (!prefix.row()) return std::nullopt;
    AssetRow first{prefix.columnText(0), prefix.columnText(1), prefix.columnText(2), prefix.columnText(3),
                   prefix.column(4), prefix.column(5), prefix.column(6), prefix.columnText(7)};
    if (prefix.row()) throw refuse(ErrorCode::Conflict, "ambiguous 12-character asset id prefix");
    return first;
}

Ordered metadataOf(const std::optional<std::string>& stored) {
    if (!stored) return nullptr;
    Ordered parsed = Ordered::parse(*stored, nullptr, false);
    return parsed.is_discarded() ? Ordered(nullptr) : parsed;
}

// The folder of a project the user owns: the path of its workspace row.
// Nullopt: no such project, or it has no local folder.
struct ProjectFolder {
    std::string projectId;
    fs::path folder;
};

std::optional<ProjectFolder> folderOf(sqlite3* db, const std::string& userId, const std::string& projectId) {
    const bool personal = projectId.empty() || projectId == "default" || projectId == "personal:" + userId;
    Statement query(db, personal
        ? "SELECT p.id, w.path FROM projects p JOIN nodetool_workspaces w ON w.id = p.workspace_id AND w.user_id = p.user_id "
          "WHERE p.user_id = ? AND p.kind = 'personal' AND p.deleted_at IS NULL ORDER BY p.created_at LIMIT 1"
        : "SELECT p.id, w.path FROM projects p JOIN nodetool_workspaces w ON w.id = p.workspace_id AND w.user_id = p.user_id "
          "WHERE p.user_id = ? AND p.id = ? AND p.deleted_at IS NULL");
    query.text(userId);
    if (!personal) query.text(projectId);
    if (!query.row()) return std::nullopt;
    fs::path folder = wire::pathFromUtf8(query.columnText(1));
    std::error_code ec;
    if (!folder.is_absolute() || !fs::is_directory(folder, ec)) return std::nullopt;
    return ProjectFolder{query.columnText(0), std::move(folder)};
}

wire::ChangeEvent eventOf(std::string kind, std::string id, std::string projectId, wire::Change change, const std::string& updatedAt,
                          const std::string& ownerId) {
    wire::ChangeEvent event;
    event.kind = std::move(kind);
    event.id = std::move(id);
    // A loose row is in its owner's Personal project, the id a read answers
    // and a scope names (5.4), as rows_write.cpp writes it.
    event.projectId = projectId.empty() || projectId == "default" ? "personal:" + ownerId : std::move(projectId);
    event.change = change;
    if (!updatedAt.empty()) event.revision = wire::Revision{updatedAt, std::nullopt};
    event.ownerId = ownerId;
    return event;
}

// The metadata keys the server owns (project-asset-file.ts, copy-asset-to-project.ts).
constexpr std::array<std::string_view, 7> kWorkspaceServerKeys{"workspace_size", "workspace_mtime", "workspace_hash", "workspace_offline",
                                                                "workspace_move_target", "workspace_move_source",
                                                                "workspace_move_published"};
constexpr std::array<std::string_view, 2> kCopySourceKeys{"copied_from_asset_id", "copied_from_hash"};

// keepFingerprint: `next` without the owned keys, then each owned key the row has.
Ordered keepOwned(const Ordered& next, const Ordered& current, bool withCopyKeys) {
    std::vector<std::string_view> owned(kWorkspaceServerKeys.begin(), kWorkspaceServerKeys.end());
    if (withCopyKeys) owned.insert(owned.end(), kCopySourceKeys.begin(), kCopySourceKeys.end());
    Ordered merged = Ordered::object();
    for (const auto& [key, value] : next.items()) {
        if (std::find(owned.begin(), owned.end(), key) == owned.end()) merged[key] = value;
    }
    for (const std::string_view key : owned) {
        if (current.is_object() && current.contains(key)) merged[std::string(key)] = current[std::string(key)];
    }
    return merged;
}

// withWorkspaceFingerprint: the metadata without the offline mark, then the fingerprint.
Ordered withFingerprint(const Ordered& metadata, const FileFacts& facts, const std::string& partialHash) {
    Ordered out = Ordered::object();
    if (metadata.is_object()) {
        for (const auto& [key, value] : metadata.items()) if (key != "workspace_offline") out[key] = value;
    }
    out["workspace_size"] = facts.size;
    out["workspace_mtime"] = facts.mtimeMs;
    out["workspace_hash"] = partialHash;
    return out;
}

// ---- the file of an asset (G5) ---------------------------------------------

// A stored workspace path as a path under `folder`. Nullopt: it is absolute,
// has a `.` or `..` part, a backslash or a NUL, and so leaves the folder.
std::optional<fs::path> pathUnder(const fs::path& folder, const std::string& stored) {
    if (stored.empty() || stored.front() == '/' || stored.find('\\') != std::string::npos || stored.find('\0') != std::string::npos) {
        return std::nullopt;
    }
    fs::path out = folder;
    std::size_t start = 0;
    while (start <= stored.size()) {
        const std::size_t slash = std::min(stored.find('/', start), stored.size());
        const std::string part = stored.substr(start, slash - start);
        if (part.empty() || part == "." || part == "..") return std::nullopt;
        const fs::path segment = wire::pathFromUtf8(part);
        if (segment.has_root_name() || segment.is_absolute()) return std::nullopt;
        out /= segment;
        start = slash + 1;
    }
    return out;
}

// Tri-state confinement check distinguishing confirmed absence from I/O/permission errors (FS-15).
enum class InsideStatus : std::uint8_t { Ok, NotFound, Outside, Error };
struct InsideResult {
    InsideStatus status = InsideStatus::Error;
    fs::path path;
};

InsideResult fileInsideChecked(const fs::path& folder, const fs::path& path) {
    std::error_code ec;
    const fs::path root = fs::canonical(folder, ec);
    if (ec) return {InsideStatus::Error, {}};
    const gapfiles::FileFactsResult factRes = gapfiles::factsOfChecked(path);
    if (factRes.status == gapfiles::FileFactsStatus::NotFound) {
        std::error_code dirEc;
        if (!fs::is_directory(root, dirEc) || dirEc) return {InsideStatus::Error, {}};
        return {InsideStatus::NotFound, {}};
    }
    if (factRes.status == gapfiles::FileFactsStatus::Error) {
        return {InsideStatus::Error, {}};
    }
    if (!factRes.facts.regular) {
        return {InsideStatus::Outside, {}};
    }
    fs::path real = fs::canonical(path, ec);
    if (ec) {
        if (ec == std::errc::no_such_file_or_directory || ec == std::errc::not_a_directory) {
            return {InsideStatus::NotFound, {}};
        }
        return {InsideStatus::Error, {}};
    }
    const fs::path relative = real.lexically_relative(root);
    if (relative.empty() || relative == "." || *relative.begin() == "..") {
        return {InsideStatus::Outside, {}};
    }
    return {InsideStatus::Ok, std::move(real)};
}

// `path` with every link resolved, while it is a regular file that is no link
// itself and stays inside `folder`. Nullopt: no such file, or it leaves.
std::optional<fs::path> fileInside(const fs::path& folder, const fs::path& path) {
    InsideResult res = fileInsideChecked(folder, path);
    if (res.status != InsideStatus::Ok) return std::nullopt;
    return std::move(res.path);
}

// The stored files of an old server asset, as assetFileNameCandidates of
// packages/protocol and assetKeyCandidates of packages/storage name them:
// the owner key, then the flat key, for each file name.
std::vector<fs::path> legacyFiles(const fs::path& assets, const std::string& userId, const std::string& id, const std::string& contentType) {
    const auto plain = [](const std::string& part) {
        return !part.empty() && part != "." && part != ".." && part.find_first_of(std::string("/\\\0", 3)) == std::string::npos;
    };
    std::vector<fs::path> out;
    if (!plain(id)) return out;
    std::vector<std::string> names{id + "." + fileExtension(contentType)};
    // A type stored before it had an extension is a `.bin` file: models,
    // fonts and Markdown, and also video/webm. assetFileNameCandidates knows
    // only the first three.
    if (names.front() != id + ".bin") names.push_back(id + ".bin");
    for (const std::string& name : names) {
        if (plain(userId)) out.push_back(assets / wire::pathFromUtf8(userId) / wire::pathFromUtf8(name));
        out.push_back(assets / wire::pathFromUtf8(name));
    }
    return out;
}

} // namespace

// The helpers above, for asset_manage.cpp (gap_names.h).
namespace gapnames {
std::string lower(std::string text) { return server::lower(std::move(text)); }
std::string isoOf(std::int64_t ms) { return server::isoOf(ms); }
std::string normalizeContentType(const std::string& contentType, const std::string& fileName) {
    return server::normalizeContentType(contentType, fileName);
}
std::string fileExtension(const std::string& contentType) { return server::fileExtension(contentType); }
std::string fileStem(const std::string& name, const std::string& contentType) { return server::fileStem(name, contentType); }
std::optional<Hashes> hashesOf(const fs::path& path, std::uint64_t size) {
    auto hashes = server::hashesOf(path, size);
    if (!hashes) return std::nullopt;
    return Hashes{std::move(hashes->full), std::move(hashes->partial)};
}
Ordered keepOwned(const Ordered& next, const Ordered& current, bool withCopyKeys) { return server::keepOwned(next, current, withCopyKeys); }
Ordered withFingerprint(const Ordered& metadata, const FileFacts& facts, const std::string& partialHash) {
    return server::withFingerprint(metadata, facts, partialHash);
}
wire::ChangeEvent eventOf(std::string kind, std::string id, std::string projectId, wire::Change change, const std::string& updatedAt,
                          const std::string& ownerId) {
    return server::eventOf(std::move(kind), std::move(id), std::move(projectId), change, updatedAt, ownerId);
}
std::optional<fs::path> pathUnder(const fs::path& folder, const std::string& stored) { return server::pathUnder(folder, stored); }
std::optional<fs::path> fileInside(const fs::path& folder, const fs::path& path) { return server::fileInside(folder, path); }
std::vector<fs::path> legacyFiles(const fs::path& assets, const std::string& userId, const std::string& id, const std::string& contentType) {
    return server::legacyFiles(assets, userId, id, contentType);
}
} // namespace gapnames

namespace {

// ---- the handoff journal (4.8) ---------------------------------------------

// One staged file. Worker thread only. `journal` is its entry on disk.
struct Handle {
    std::string handle;  // also the staged asset id, so a repeat finds its row
    std::uint64_t connection = 0;
    std::string userId;
    std::string projectId;
    fs::path folder;
    std::string target;  // workspace path of the import, relative to `folder`
    std::string name;
    std::string contentType;
    fs::path staging;
    fs::path journal;
};

Json journalOf(const Handle& handle, const std::string& instanceId, std::string_view state) {
    return {{"handle", handle.handle}, {"assetId", handle.handle}, {"userId", handle.userId}, {"projectId", handle.projectId},
            {"folder", wire::pathUtf8(handle.folder)}, {"target", handle.target}, {"staging", wire::pathUtf8(handle.staging)},
            {"state", state}, {"daemon", instanceId}};
}

bool writeJournal(const Handle& handle, const Json& entry) { return writeFileAtomic(handle.journal, entry.dump()); }

// Removes `path` only while it is the file with this identity: a file that
// another process put under the name stays.
void removeIfSame(const fs::path& path, std::uint64_t device, std::uint64_t inode) {
    const auto facts = factsOf(path);
    if (facts && facts->regular && facts->device == device && facts->inode == inode) gapfiles::removeFile(path);
}

void dropHandleFiles(const fs::path& journal, const fs::path& staging) {
    gapfiles::removeFile(staging);
    gapfiles::removeFile(journal);
}

// The recovery of 4.8, for every entry an earlier daemon run left in the
// staging folder of a workspace row.
// FS-11: opens folder/.nodetool/staging via pinned no-follow directory handles
// and reads/unlinks entries relative to the verified handle.
// FS-14: restores unfinished assets.replaceBytes backups when SQLite did not commit.
void recover(sqlite3* db) {
    std::vector<fs::path> folders;
    {
        Statement query(db, "SELECT DISTINCT path FROM nodetool_workspaces");
        while (query.row()) folders.push_back(wire::pathFromUtf8(query.columnText(0)));
    }
    const auto isSafeBackupName = [](std::string_view name) noexcept {
        return name.size() > 4 && name.ends_with(".bak") &&
               name.find('/') == std::string_view::npos &&
               name.find('\\') == std::string_view::npos &&
               name.find('\0') == std::string_view::npos &&
               name != "." && name != "..";
    };
    for (const fs::path& folder : folders) {
        if (!folder.is_absolute()) continue;
        const auto rootDir = gapfiles::PinnedDir::openNoFollow(folder);
        if (!rootDir) continue;
        const auto nodetoolDir = rootDir->openChildDir(".nodetool");
        if (!nodetoolDir) continue;
        const auto stagingDir = nodetoolDir->openChildDir("staging");
        if (!stagingDir) continue;
        const auto entryNames = stagingDir->listEntryNames();
        if (!entryNames) continue;

        std::set<std::string> retainedNames;
        for (const std::string& name : *entryNames) {
            if (name.size() <= 5 || !name.ends_with(".json")) continue;
            const auto content = stagingDir->readRegularFile(name);
            const Json entry = content ? Json::parse(*content, nullptr, false) : Json();
            const std::string stem = name.substr(0, name.size() - 5);
            const std::string partName = stem + ".part";
            const std::string state = stringOf(entry, "state");
            const std::string assetId = stringOf(entry, "assetId");
            const std::string targetStr = stringOf(entry, "target");

            const auto uintOf = [&](const char* key) -> std::optional<std::uint64_t> {
                if (!entry.is_object()) return std::nullopt;
                const auto it = entry.find(key);
                if (it == entry.end()) return std::nullopt;
                if (it->is_number_unsigned()) return it->get<std::uint64_t>();
                if (it->is_number_integer() && it->get<std::int64_t>() >= 0) {
                    return static_cast<std::uint64_t>(it->get<std::int64_t>());
                }
                return std::nullopt;
            };
            const auto doubleOf = [&](const char* key) -> std::optional<double> {
                if (!entry.is_object()) return std::nullopt;
                const auto it = entry.find(key);
                return it != entry.end() && it->is_number() ? std::optional(it->get<double>()) : std::nullopt;
            };

            if (state == "replacing" || state == "replaced") {
                const std::string backupName = stringOf(entry, "backup");
                const std::string nextUpdatedAt = stringOf(entry, "nextUpdatedAt");
                bool committed = false;
                bool keepJournal = false;
                if (!assetId.empty() && !nextUpdatedAt.empty()) {
                    Statement query(db, "SELECT updated_at FROM nodetool_assets WHERE id = ?");
                    const int rc = query.text(assetId).step();
                    if (rc == SQLITE_ROW) {
                        const std::string curUpdatedAt = query.columnText(0);
                        const std::int64_t curMs = msOfIso(curUpdatedAt);
                        const std::int64_t nextMs = msOfIso(nextUpdatedAt);
                        committed = (curUpdatedAt == nextUpdatedAt) || (curMs >= 0 && nextMs >= 0 && curMs >= nextMs);
                    } else if (rc != SQLITE_DONE) {
                        // F3: indeterminate DB/prepare error — retain journal and skip rollback
                        // rather than risking overwriting committed bytes with a stale backup.
                        keepJournal = true;
                    }
                }
                if (!keepJournal && !committed && !targetStr.empty()) {
                    const auto stored = pathUnder(folder, targetStr);
                    const bool existedBefore = entry.is_object() && entry.value("existedBefore", false);
                    const std::string newSha256 = stringOf(entry, "newSha256");
                    const std::string origSha256 = stringOf(entry, "origSha256");
                    if (stored) {
                        const InsideResult checked = fileInsideChecked(folder, *stored);
                        if (checked.status == InsideStatus::Ok) {
                            const auto facts = factsOf(checked.path);
                            const auto hashes = (facts && facts->regular) ? hashesOf(checked.path, facts->size) : std::nullopt;
                            if (!hashes) {
                                keepJournal = true;
                            } else {
                                const bool alreadyOriginal = existedBefore && !origSha256.empty() && hashes->full == origSha256;
                                const auto device = uintOf("device");
                                const auto inode = uintOf("inode");
                                const bool hasIdentity = device.has_value() && inode.has_value();
                                const bool identityMatch = hasIdentity && *device == facts->device && *inode == facts->inode;
                                const bool hashMatch = !newSha256.empty() && hashes->full == newSha256;
                                // F4: require content hash match (and identity match when recorded)
                                // so an external in-place edit sharing the same inode is never clobbered.
                                const bool isOurReplacement = hashMatch && (!hasIdentity || identityMatch);
                                if (alreadyOriginal) {
                                    // Already at original bytes: safe to clean journal.
                                } else if (isOurReplacement) {
                                    if (existedBefore) {
                                        const auto backupBytes = isSafeBackupName(backupName)
                                            ? stagingDir->readRegularFile(backupName)
                                            : std::nullopt;
                                        if (!backupBytes || !rootDir->writeRelativeDurable(wire::pathFromUtf8(targetStr), *backupBytes)) {
                                            keepJournal = true;
                                        }
                                    } else {
                                        if (!rootDir->unlinkRelativeNoFollow(wire::pathFromUtf8(targetStr))) {
                                            keepJournal = true;
                                        }
                                    }
                                } else {
                                    // Target diverged (e.g. external in-place or replacing edit):
                                    // preserve the file and retain journal + backup.
                                    keepJournal = true;
                                }
                            }
                        } else if (checked.status == InsideStatus::NotFound && existedBefore) {
                            const auto backupBytes = isSafeBackupName(backupName)
                                ? stagingDir->readRegularFile(backupName)
                                : std::nullopt;
                            if (!backupBytes || !rootDir->writeRelativeDurable(wire::pathFromUtf8(targetStr), *backupBytes)) {
                                keepJournal = true;
                            }
                        } else if (checked.status == InsideStatus::Error || checked.status == InsideStatus::Outside) {
                            keepJournal = true;
                        }
                    }
                }
                if (keepJournal) {
                    retainedNames.insert(name);
                    retainedNames.insert(partName);
                    if (isSafeBackupName(backupName)) retainedNames.insert(backupName);
                } else {
                    (void)stagingDir->unlinkEntry(partName);
                    if (isSafeBackupName(backupName)) (void)stagingDir->unlinkEntry(backupName);
                    (void)stagingDir->unlinkEntry(name);
                }
                continue;
            }

            const bool published = state == "publishing" || state == "published" || state == "copying" || state == "copied";
            bool rowExists = false;
            bool dbQueryFailed = false;
            if (published && !assetId.empty()) {
                Statement query(db, "SELECT 1 FROM nodetool_assets WHERE id = ?");
                const int rc = query.text(assetId).step();
                if (rc == SQLITE_ROW) rowExists = true;
                else if (rc != SQLITE_DONE) dbQueryFailed = true;
            }
            if (dbQueryFailed) {
                retainedNames.insert(name);
                retainedNames.insert(partName);
                continue;
            }
            if (published && !rowExists && !targetStr.empty()) {
                // The crash was after the publication and before the commit: the
                // target leaves only when it is the file this daemon published
                // and lies strictly inside the project folder.
                const auto stored = pathUnder(folder, targetStr);
                const auto target = stored ? fileInside(folder, *stored) : std::nullopt;
                if (target) {
                    const auto facts = factsOf(*target);
                    bool ours = false;
                    if (facts && facts->regular && entry.is_object()) {
                        if (state == "copied") {
                            const auto hashes = hashesOf(*target, facts->size);
                            const auto size = uintOf("size");
                            const auto mtimeMs = doubleOf("mtimeMs");
                            ours = size && *size == facts->size && mtimeMs && *mtimeMs == facts->mtimeMs &&
                                   hashes && hashes->full == stringOf(entry, "sha256");
                        } else if (state == "copying" && !entry.contains("inode")) {
                            // The crash was between the creation of the target and the
                            // entry with its identity. This daemon's target is empty
                            // then, so only an empty file leaves.
                            ours = facts->size == 0;
                        } else {
                            // `copying` names the identity of the target this daemon created.
                            const auto device = uintOf("device");
                            const auto inode = uintOf("inode");
                            ours = device && *device == facts->device && inode && *inode == facts->inode;
                        }
                    }
                    if (ours) (void)rootDir->unlinkRelativeNoFollow(wire::pathFromUtf8(targetStr));
                }
            }
            (void)stagingDir->unlinkEntry(partName);
            (void)stagingDir->unlinkEntry(name);
        }
        // A temporary journal name or orphan staging/backup file of a write that did not finish.
        for (const std::string& name : *entryNames) {
            if (retainedNames.contains(name)) continue;
            if (name.ends_with(".tmp") || name.ends_with(".part") || name.ends_with(".bak")) {
                (void)stagingDir->unlinkEntry(name);
            }
        }
    }
}

} // namespace

// ---- the store -------------------------------------------------------------

struct GapStore::Shared {
    std::mutex mutex;
    std::condition_variable wake;
    std::deque<std::function<void()>> jobs;  // guarded by mutex
    bool stopping = false;                   // guarded by mutex
    bool ended = false;                      // guarded by mutex: the worker has returned
    std::condition_variable endedSignal;

    std::mutex stagedMutex;
    std::map<std::string, GapStore::StagedHandleInfo> stagedRegistry;  // guarded by stagedMutex

    // Worker thread only from here.
    Db db;
    fs::path database;
    std::string instanceId;
    // <data folder>/assets: the files of old server assets, stored by id.
    fs::path assetsDir;
    std::map<std::string, Handle> handles;
    bool refuseRename = false;
    ImportCrash crashAt = ImportCrash::None;

    void registerStaged(const Handle& h) {
        const gapfiles::DirIdentity folderId = gapfiles::dirIdentityOf(h.folder);
        std::lock_guard lock(stagedMutex);
        stagedRegistry[h.handle] = GapStore::StagedHandleInfo{h.userId, h.folder, h.staging, h.journal, folderId};
    }

    void unregisterStaged(const std::string& id) {
        std::lock_guard lock(stagedMutex);
        stagedRegistry.erase(id);
    }

    void post(std::function<void()> job) {
        {
            std::lock_guard lock(mutex);
            if (stopping) return;
            jobs.push_back(std::move(job));
        }
        wake.notify_one();
    }

    void crashIf(ImportCrash point) const {
        if (crashAt == point) std::_Exit(72);
    }

    GapOutcome run(const GapRequest& request);
    GapOutcome updateMetadata(const GapRequest& request);
    GapOutcome stage(const GapRequest& request);
    GapOutcome importAsset(const GapRequest& request);
    GapOutcome discard(const GapRequest& request);
    GapOutcome localPath(const GapRequest& request) const;
    GapOutcome replaceBytes(const GapRequest& request);
    GapOutcome rescanAssets(const GapRequest& request);
    GapOutcome createProject(const GapRequest& request);
    GapOutcome disposeProjectFolder(const GapRequest& request);
    std::optional<Refusal> fill(Handle& handle, const Json& params, bool trusted);
};

namespace {

GapOutcome failed(Refusal refusal) {
    GapOutcome out;
    out.error = std::move(refusal.error);
    return out;
}

GapOutcome assetOutcome(const std::string& id, std::string projectId, wire::Change change, const std::string& updatedAt,
                        const std::string& userId) {
    GapOutcome out;
    out.payloadProcedure = "assets.get";
    out.payloadInput = Json{{"id", id}}.dump();
    out.events.push_back(eventOf("asset", id, std::move(projectId), change, updatedAt, userId));
    return out;
}

} // namespace

GapOutcome GapStore::Shared::run(const GapRequest& request) {
    // The Library writes (assets.manage.v1): a rename, a move, a favorite, a folder, a delete and a relink.
    if (assetmanage::handles(request.method, request.params)) return assetmanage::run(db.get(), assetsDir, request);
    if (request.method == "assets.updateMetadata") return updateMetadata(request);
    if (request.method == "assets.stage") return stage(request);
    if (request.method == "assets.import") return importAsset(request);
    if (request.method == "assets.discard") return discard(request);
    if (request.method == "assets.localPath") return localPath(request);
    if (request.method == "assets.replaceBytes") return replaceBytes(request);
    if (request.method == "assets.rescan") return rescanAssets(request);
    if (request.method == "projects.create") return createProject(request);
    if (request.method == "projects.disposeFolder") return disposeProjectFolder(request);
    return failed(refuse(ErrorCode::Unsupported, "unknown method " + request.method, {{"capability", nullptr}}));
}

// assets.update with expected_metadata (packages/websocket/src/trpc/routers/assets.ts,
// Asset.saveIfMetadataMatches): the compare and the update in one transaction.
GapOutcome GapStore::Shared::updateMetadata(const GapRequest& request) {
    const Json& params = request.params;
    const std::string id = stringOf(params, "id");
    if (id.empty() || !params.contains("metadata") || !params["metadata"].is_object() || !params.contains("expectedMetadata")) {
        return failed(refuse(ErrorCode::Validation, "assets.updateMetadata needs id, expectedMetadata and a metadata object"));
    }
    Transaction transaction(db.get());
    if (!transaction.open()) return failed(refuse(ErrorCode::Busy, "the database is busy"));
    const auto row = findAsset(db.get(), request.userId, id);
    if (!row) return failed(refuse(ErrorCode::NotFound, "Asset not found"));
    if (!Limit::of(params).covers(request.userId, row->projectId)) return failed(outsideScope("Asset " + id));
    const Ordered current = metadataOf(row->metadata);
    // isDeepStrictEqual of the server: the same keys and values, in any key order.
    if (Json::parse(current.dump()) != params["expectedMetadata"]) {
        return failed(refuse(ErrorCode::Conflict, "Asset metadata changed. Reload it and try again."));
    }
    const Ordered sent = Ordered::parse(params["metadata"].dump(), nullptr, false);
    // The order of the keys the caller sent is lost in the request header, so
    // the keys the row has keep their place and new keys follow.
    Ordered ordered = Ordered::object();
    if (current.is_object()) {
        for (const auto& [key, value] : current.items()) if (sent.contains(key)) ordered[key] = sent[key];
    }
    for (const auto& [key, value] : sent.items()) if (!ordered.contains(key)) ordered[key] = value;
    const std::string& resolvedId = row->id;
    const Ordered next = row->externalPath ? ordered : keepOwned(ordered, current, row->workspacePath.has_value());
    const std::string updatedAt = nowIso();
    Statement update(db.get(), "UPDATE nodetool_assets SET metadata = ?, updated_at = ? WHERE id = ? AND user_id = ?");
    if (!update.text(next.dump()).text(updatedAt).text(resolvedId).text(request.userId).done()) {
        return failed(refuse(ErrorCode::Internal, "the asset row was not written"));
    }
    if (sqlite3_changes(db.get()) <= 0) {
        return failed(refuse(ErrorCode::NotFound, "Asset not found"));
    }
    if (!transaction.commit()) {
        return failed(refuse(ErrorCode::Internal, "the asset row was not written"));
    }
    return assetOutcome(resolvedId, row->projectId, wire::Change::Updated, updatedAt, request.userId);
}

// assets.stage (4.8): a staging file in the file system of the target, and its journal entry.
GapOutcome GapStore::Shared::stage(const GapRequest& request) {
    const Json& params = request.params;
    const std::string name = stringOf(params, "name");
    if (name.empty()) return failed(refuse(ErrorCode::Validation, "assets.stage needs a name"));
    const auto folder = folderOf(db.get(), request.userId, stringOf(params, "projectId"));
    if (!folder) return failed(refuse(ErrorCode::NotFound, "the project has no folder on this machine", {{"projectId", stringOf(params, "projectId")}}));
    if (!Limit::of(params).covers(request.userId, folder->projectId)) return failed(outsideScope("Project " + folder->projectId));

    Handle handle;
    handle.handle = transport::randomHex32();
    handle.connection = request.connection;
    handle.userId = request.userId;
    handle.projectId = folder->projectId;
    handle.folder = folder->folder;
    handle.name = name;
    handle.contentType = normalizeContentType(stringOf(params, "contentType"), name);

    // The first free name, as claimFile of asset-services picks it: not a
    // name in the directory, not the file of a row, not the target of a handle.
    std::set<std::string> taken;
    std::error_code ec;
    for (const auto& item : fs::directory_iterator(handle.folder / kImportedDir, ec)) taken.insert(lower(wire::pathUtf8(item.path().filename())));
    for (const auto& [key, other] : handles) {
        if (other.folder == handle.folder) taken.insert(lower(wire::pathUtf8(wire::pathFromUtf8(other.target).filename())));
    }
    const std::string stem = fileStem(name, handle.contentType);
    const std::string suffix = "." + fileExtension(handle.contentType);
    for (int n = 1; n <= kMaxFileSuffix && handle.target.empty(); ++n) {
        const std::string fileName = (n == 1 ? stem : stem + "-" + std::to_string(n)) + suffix;
        if (taken.contains(lower(fileName))) continue;
        const std::string path = std::string(kImportedDir) + "/" + fileName;
        Statement query(db.get(), "SELECT 1 FROM nodetool_assets WHERE user_id = ? AND project_id = ? AND workspace_path = ?");
        if (query.text(request.userId).text(handle.projectId).text(path).row()) continue;
        handle.target = path;
    }
    if (handle.target.empty()) return failed(refuse(ErrorCode::InUse, "no free file name for " + stem + suffix));

    const fs::path nodetoolDir = handle.folder / ".nodetool";
    const fs::path stagingDir = handle.folder / kStagingDir;
    if (fs::symlink_status(nodetoolDir, ec).type() == fs::file_type::symlink ||
        fs::symlink_status(stagingDir, ec).type() == fs::file_type::symlink) {
        return failed(refuse(ErrorCode::GrantDenied, "staging directory cannot be a symlink"));
    }
    fs::create_directories(stagingDir, ec);
    if (fs::symlink_status(nodetoolDir, ec).type() == fs::file_type::symlink ||
        fs::symlink_status(stagingDir, ec).type() == fs::file_type::symlink) {
        return failed(refuse(ErrorCode::GrantDenied, "staging directory cannot be a symlink"));
    }
    handle.staging = stagingDir / (handle.handle + ".part");
    handle.journal = stagingDir / (handle.handle + ".json");
    if (gapfiles::createExclusive(handle.staging) != Created::Done) {
        return failed(refuse(ErrorCode::Internal, "cannot create the staging file: " + gapfiles::lastError()));
    }
    if (!writeJournal(handle, journalOf(handle, instanceId, "staged"))) {
        gapfiles::removeFile(handle.staging);
        return failed(refuse(ErrorCode::Internal, "cannot write the journal entry"));
    }
    GapOutcome out;
    out.result = {{"handle", handle.handle}, {"assetId", handle.handle}, {"path", wire::pathUtf8(handle.staging)}};
    registerStaged(handle);
    handles.emplace(handle.handle, std::move(handle));
    return out;
}

// The fill of 4.8 for a `source`: the daemon copies it into the staging file.
std::optional<Refusal> GapStore::Shared::fill(Handle& handle, const Json& params, bool trusted) {
    const std::string source = stringOf(params, "source");
    if (source.empty()) return std::nullopt;
    if (!trusted) {
        return refuse(ErrorCode::GrantDenied, "reading a host source file requires a trusted session");
    }
    const fs::path sourcePath = wire::pathFromUtf8(source);
    const auto facts = factsOf(sourcePath);
    if (!sourcePath.is_absolute() || !facts || !facts->regular) {
        return refuse(ErrorCode::NotFound, "the source is not a file on this machine", {{"source", source}});
    }
    if (!gapfiles::fillFrom(sourcePath, handle.staging)) {
        return refuse(ErrorCode::Internal, "cannot copy the source into the staging file: " + gapfiles::lastError());
    }
    return std::nullopt;
}

// assets.import (4.8): publish the staging file under its target name, write the row.
GapOutcome GapStore::Shared::importAsset(const GapRequest& request) {
    const Json& params = request.params;
    const std::string id = stringOf(params, "handle");
    const auto found = handles.find(id);
    if (found == handles.end() || found->second.userId != request.userId) {
        // A repeat after the commit: the staged asset id is the handle.
        if (const auto row = findAsset(db.get(), request.userId, id)) {
            if (!Limit::of(params).covers(request.userId, row->projectId)) return failed(outsideScope("Asset " + id));
            GapOutcome out;
            out.result = {{"replayed", true}};
            out.payloadProcedure = "assets.get";
            out.payloadInput = Json{{"id", row->id}}.dump();
            return out;
        }
        return failed(refuse(ErrorCode::NotFound, "no staged file has this handle", {{"handle", id}}));
    }
    Handle& handle = found->second;
    if (!Limit::of(params).covers(request.userId, handle.projectId)) return failed(outsideScope("Project " + handle.projectId));
    if (auto refusal = fill(handle, params, request.trusted)) return failed(std::move(*refusal));
    const auto staged = factsOf(handle.staging);
    if (!staged || !staged->regular) return failed(refuse(ErrorCode::NotFound, "the staging file is gone", {{"handle", id}}));
    const auto hashes = hashesOf(handle.staging, staged->size);
    if (!hashes) return failed(refuse(ErrorCode::Internal, "cannot read the staging file"));

    // Publish. The journal first names what is about to appear at the target.
    Json entry = journalOf(handle, instanceId, "publishing");
    entry["device"] = staged->device;
    entry["inode"] = staged->inode;
    entry["size"] = staged->size;
    entry["mtimeMs"] = staged->mtimeMs;
    entry["sha256"] = hashes->full;
    if (!writeJournal(handle, entry)) return failed(refuse(ErrorCode::Internal, "cannot write the journal entry"));
    crashIf(ImportCrash::BeforePublish);

    const fs::path target = handle.folder / wire::pathFromUtf8(handle.target);
    std::error_code ec;
    fs::create_directories(target.parent_path(), ec);
    // A failed write leaves the entry of the publication. Recovery then finds
    // no target with the identity it names, and removes only the entry.
    const auto backToStaged = [&] { (void)writeJournal(handle, journalOf(handle, instanceId, "staged")); };
    // The identity of the file this call puts under the target name.
    std::uint64_t ownDevice = staged->device;
    std::uint64_t ownInode = staged->inode;
    switch (renameExclusive(handle.staging, target, refuseRename)) {
    case Renamed::Done:
        entry["state"] = "published";
        break;
    case Renamed::Exists:
        backToStaged();
        return failed(refuse(ErrorCode::InUse, "a file with the target name exists", {{"path", handle.target}}));
    case Renamed::Failed:
        backToStaged();
        return failed(refuse(ErrorCode::Internal, "cannot publish the staging file: " + gapfiles::lastError()));
    case Renamed::Refused: {
        // The fallback of packages/storage/src/safe-root.ts: create the target
        // exclusively, copy, sync, then remove the staging file. The journal
        // says `copying` before the target exists, with no identity yet:
        // recovery then removes the target only while it is empty.
        entry["state"] = "copying";
        entry.erase("device");
        entry.erase("inode");
        if (!writeJournal(handle, entry)) {
            backToStaged();
            return failed(refuse(ErrorCode::Internal, "cannot write the journal entry"));
        }
        crashIf(ImportCrash::BeforeCopyTarget);
        if (const Created made = gapfiles::createExclusive(target); made != Created::Done) {
            const std::string why = gapfiles::lastError();
            backToStaged();
            return failed(made == Created::Exists ? refuse(ErrorCode::InUse, "a file with the target name exists", {{"path", handle.target}})
                                                  : refuse(ErrorCode::Internal, "cannot create the target: " + why));
        }
        // The target is this daemon's file until the copy is whole: recovery knows it by identity.
        crashIf(ImportCrash::AfterCopyTarget);
        const auto made = factsOf(target);
        if (made) {
            ownDevice = made->device;
            ownInode = made->inode;
            entry["device"] = made->device;
            entry["inode"] = made->inode;
        }
        if (!made || !writeJournal(handle, entry)) {
            // Without the identity on disk the copy does not start: the target is still empty.
            if (made) removeIfSame(target, ownDevice, ownInode);
            backToStaged();
            return failed(refuse(ErrorCode::Internal, "cannot write the journal entry"));
        }
        if (!gapfiles::copyBytes(handle.staging, target)) {
            const std::string why = gapfiles::lastError();
            removeIfSame(target, ownDevice, ownInode);
            backToStaged();
            return failed(refuse(ErrorCode::Internal, "cannot copy the staging file to the target: " + why));
        }
        const auto copied = factsOf(target);
        entry["state"] = "copied";
        entry["size"] = copied ? copied->size : staged->size;
        entry["mtimeMs"] = copied ? copied->mtimeMs : staged->mtimeMs;
        gapfiles::removeFile(handle.staging);
        break;
    }
    }
    // A failed write is not an error of the import: the entry on disk still
    // names the target by its identity, which the rename and the copy keep,
    // so recovery finds the file by it.
    (void)writeJournal(handle, entry);
    crashIf(ImportCrash::AfterPublish);

    // Commit: the row with the staged asset id.
    const auto placed = factsOf(target).value_or(*staged);
    const Ordered sent = params.contains("metadata") && params["metadata"].is_object()
                             ? Ordered::parse(params["metadata"].dump(), nullptr, false)
                             : Ordered::object();
    std::optional<double> duration;
    if (const auto it = params.find("duration"); it != params.end() && it->is_number()) {
        const double value = it->get<double>();
        if (std::isfinite(value) && value >= 0.0) duration = value;
    } else if (const auto metaDur = sent.find("duration"); metaDur != sent.end() && metaDur->is_number()) {
        const double value = metaDur->get<double>();
        if (std::isfinite(value) && value >= 0.0) duration = value;
    }
    const std::string metadata = withFingerprint(sent, placed, hashes->partial).dump();
    const std::string now = nowIso();
    const std::string parentId = stringOf(params, "parentId");
    const auto optional = [&](const char* key) {
        const std::string value = stringOf(params, key);
        return value.empty() ? std::optional<std::string>() : std::optional<std::string>(value);
    };
    Statement insert(db.get(),
                     "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, workspace_path, size, duration, "
                     "metadata, workflow_id, job_id, favorite, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)");
    insert.text(handle.handle).text(handle.userId).text(handle.projectId).text(parentId.empty() ? handle.userId : parentId)
        .text(handle.name).text(handle.contentType).text(handle.target).integer(static_cast<std::int64_t>(placed.size))
        .realOrNull(duration)
        .text(metadata).textOrNull(optional("workflowId")).textOrNull(optional("jobId")).text(now).text(now);
    if (!insert.done()) {
        // No row names the file, so the file this call published leaves again,
        // while it is still that file.
        removeIfSame(target, ownDevice, ownInode);
        dropHandleFiles(handle.journal, handle.staging);
        unregisterStaged(handle.handle);
        handles.erase(found);
        return failed(refuse(ErrorCode::Internal, "the asset row was not written"));
    }
    crashIf(ImportCrash::AfterRow);
    dropHandleFiles(handle.journal, handle.staging);
    GapOutcome out = assetOutcome(handle.handle, handle.projectId, wire::Change::Created, now, handle.userId);
    out.result = {{"replayed", false}};
    unregisterStaged(handle.handle);
    handles.erase(found);
    return out;
}

// assets.discard (G1): the staging file and the journal entry of a handle
// that reached no import leave. The handle is the staged asset id, so a
// handle whose import committed names a row: that is a conflict.
GapOutcome GapStore::Shared::discard(const GapRequest& request) {
    const Json& params = request.params;
    const std::string id = stringOf(params, "handle");
    if (id.empty()) return failed(refuse(ErrorCode::Validation, "assets.discard needs a handle"));
    const auto found = handles.find(id);
    if (found != handles.end() && found->second.userId == request.userId) {
        if (!Limit::of(params).covers(request.userId, found->second.projectId)) return failed(outsideScope("Project " + found->second.projectId));
        dropHandleFiles(found->second.journal, found->second.staging);
        unregisterStaged(found->first);
        handles.erase(found);
        return {};
    }
    if (const auto row = findAsset(db.get(), request.userId, id)) {
        if (!Limit::of(params).covers(request.userId, row->projectId)) return failed(outsideScope("Asset " + id));
        return failed(refuse(ErrorCode::Conflict, "the handle reached an import", {{"handle", id}, {"assetId", id}}));
    }
    return failed(refuse(ErrorCode::NotFound, "no staged file has this handle", {{"handle", id}}));
}

// assets.localPath (G5): the absolute path of the file of an owned asset, for
// a trusted host that reads the file itself. The file of a project asset is a
// regular file inside its project folder. An asset with no workspace path is
// an old server asset, stored by id under <data folder>/assets. An external
// file is outside every folder the daemon checks, so it has no path here.
GapOutcome GapStore::Shared::localPath(const GapRequest& request) const {
    const Json& params = request.params;
    const std::string id = stringOf(params, "id");
    if (id.empty()) return failed(refuse(ErrorCode::Validation, "assets.localPath needs an id"));
    const auto row = findAsset(db.get(), request.userId, id);
    if (!row) return failed(refuse(ErrorCode::NotFound, "Asset not found"));
    if (!Limit::of(params).covers(request.userId, row->projectId)) return failed(outsideScope("Asset " + id));
    std::optional<fs::path> path;
    if (row->externalPath && !row->externalPath->empty()) {
        // No path: see above.
    } else if (row->workspacePath && !row->workspacePath->empty()) {
        if (const auto folder = folderOf(db.get(), request.userId, row->projectId)) {
            if (const auto stored = pathUnder(folder->folder, *row->workspacePath)) path = fileInside(folder->folder, *stored);
        }
    } else {
        for (const fs::path& candidate : legacyFiles(assetsDir, request.userId, id, row->contentType)) {
            path = fileInside(assetsDir, candidate);
            if (path) break;
        }
    }
    if (!path) return failed(refuse(ErrorCode::NotFound, "The file of " + row->name + " cannot be reached on this machine", {{"id", id}}));
    GapOutcome out;
    out.result = {{"path", wire::pathUtf8(*path)}};
    return out;
}

// assets.replaceBytes: the staged bytes replace the file of an asset in its project folder.
GapOutcome GapStore::Shared::replaceBytes(const GapRequest& request) {
    const Json& params = request.params;
    const std::string id = stringOf(params, "id");
    const auto row = findAsset(db.get(), request.userId, id);
    if (!row) return failed(refuse(ErrorCode::NotFound, "Asset not found"));
    if (!Limit::of(params).covers(request.userId, row->projectId)) return failed(outsideScope("Asset " + id));
    const auto found = handles.find(stringOf(params, "handle"));
    if (found == handles.end() || found->second.userId != request.userId) {
        return failed(refuse(ErrorCode::NotFound, "no staged file has this handle", {{"handle", stringOf(params, "handle")}}));
    }
    Handle& handle = found->second;
    const auto folder = folderOf(db.get(), request.userId, row->projectId);
    if (!row->workspacePath || !folder) {
        return failed(refuse(ErrorCode::Unsupported, "the asset has no file in a project folder", {{"capability", nullptr}}));
    }
    const auto stored = pathUnder(folder->folder, *row->workspacePath);
    if (!stored) {
        return failed(refuse(ErrorCode::Validation, "the asset path leaves the project folder"));
    }
    std::error_code ec;
    const fs::path root = fs::canonical(folder->folder, ec);
    if (ec) return failed(refuse(ErrorCode::NotFound, "the project folder cannot be reached on this machine"));
    const fs::file_status st = fs::symlink_status(*stored, ec);
    if (!ec && !fs::is_regular_file(st)) {
        return failed(refuse(ErrorCode::Validation, "the asset path is not a regular file inside the project folder"));
    }
    const fs::path target = fs::weakly_canonical(*stored, ec);
    const fs::path relative = ec ? fs::path() : target.lexically_relative(root);
    if (ec || relative.empty() || relative == "." || *relative.begin() == "..") {
        return failed(refuse(ErrorCode::Validation, "the asset path leaves the project folder"));
    }
    if (auto refusal = fill(handle, params, request.trusted)) return failed(std::move(*refusal));
    const auto staged = factsOf(handle.staging);
    if (!staged || !staged->regular) return failed(refuse(ErrorCode::NotFound, "the staging file is gone"));
    const auto hashes = hashesOf(handle.staging, staged->size);
    if (!hashes) return failed(refuse(ErrorCode::Internal, "cannot read the staging file"));

    // FS-14: back up existing target bytes and journal the replacement durably BEFORE
    // overwriting target on disk, so DB failure or crash recovery restores previous bytes.
    const auto beforeFacts = factsOf(target);
    const bool existedBefore = beforeFacts && beforeFacts->regular;
    std::optional<Hashes> beforeHashes;
    if (existedBefore) {
        beforeHashes = hashesOf(target, beforeFacts->size);
        if (!beforeHashes) return failed(refuse(ErrorCode::Internal, "cannot read existing asset file before replacement"));
    }

    const bool sameStagingFolder = (handle.folder == folder->folder);
    fs::path replaceStagingDir = handle.staging.parent_path();
    fs::path replaceJournal = handle.journal;
    if (!sameStagingFolder) {
        const fs::path nd = folder->folder / ".nodetool";
        const fs::path stDir = folder->folder / kStagingDir;
        if (fs::symlink_status(nd, ec).type() == fs::file_type::symlink ||
            fs::symlink_status(stDir, ec).type() == fs::file_type::symlink) {
            return failed(refuse(ErrorCode::GrantDenied, "staging directory cannot be a symlink"));
        }
        fs::create_directories(stDir, ec);
        if (ec || fs::symlink_status(nd, ec).type() == fs::file_type::symlink ||
            fs::symlink_status(stDir, ec).type() == fs::file_type::symlink) {
            return failed(refuse(ErrorCode::GrantDenied, "staging directory cannot be a symlink"));
        }
        replaceStagingDir = stDir;
        replaceJournal = stDir / (handle.handle + ".json");
    }
    const std::string backupName = handle.handle + ".bak";
    const fs::path backupFile = replaceStagingDir / backupName;
    if (existedBefore && !gapfiles::copyFileDurable(target, backupFile)) {
        return failed(refuse(ErrorCode::Internal, "cannot back up existing asset file: " + gapfiles::lastError()));
    }

    // New bytes are a new version: updated_at moves forward even inside one millisecond.
    const std::string updatedAt = nextIsoAfter(row->updatedAt);
    const std::string& resolvedId = row->id;
    Json replaceEntry = {
        {"handle", handle.handle},
        {"assetId", resolvedId},
        {"userId", request.userId},
        {"projectId", row->projectId},
        {"folder", wire::pathUtf8(folder->folder)},
        {"target", *row->workspacePath},
        {"state", "replacing"},
        {"existedBefore", existedBefore},
        {"backup", existedBefore ? backupName : std::string()},
        {"prevUpdatedAt", row->updatedAt},
        {"nextUpdatedAt", updatedAt},
        {"newSha256", hashes->full},
        {"origSha256", beforeHashes ? beforeHashes->full : std::string()},
        {"daemon", instanceId},
    };
    if (!gapfiles::writeFileDurable(replaceJournal, replaceEntry.dump())) {
        if (existedBefore) gapfiles::removeFile(backupFile);
        return failed(refuse(ErrorCode::Internal, "cannot write the replacement journal entry"));
    }

    const auto rollbackTarget = [&](const std::optional<FileFacts>& placedOpt) -> bool {
        const auto curFacts = factsOf(target);
        if (!curFacts || !curFacts->regular) return false;
        const auto curH = hashesOf(target, curFacts->size);
        if (!curH) return false;
        if (existedBefore && beforeHashes && curH->full == beforeHashes->full) {
            return true;
        }
        // F4: require content hash match (and identity match when captured) so an external
        // in-place edit sharing the same inode is never clobbered; on divergence return false
        // so the file is preserved and the journal + backup are retained.
        const bool identityOk = !placedOpt || (curFacts->device == placedOpt->device && curFacts->inode == placedOpt->inode);
        if (curH->full != hashes->full || !identityOk) {
            return false;
        }
        if (existedBefore) {
            return gapfiles::copyFileDurable(backupFile, target);
        }
        return gapfiles::unlinkFile(target) && gapfiles::syncDirectory(target.parent_path());
    };

    if (!existedBefore) {
        fs::create_directories(target.parent_path(), ec);
    }
    const gapfiles::PlaceResult replacedRes = gapfiles::replaceFileDurable(handle.staging, target);
    if (replacedRes == gapfiles::PlaceResult::SyncFailed) {
        const auto placedOpt = factsOf(target);
        const bool restored = rollbackTarget(placedOpt);
        if (restored) {
            if (existedBefore) gapfiles::removeFile(backupFile);
            if (replaceJournal != handle.journal) gapfiles::removeFile(replaceJournal);
            dropHandleFiles(handle.journal, handle.staging);
        } else {
            if (replaceJournal != handle.journal) dropHandleFiles(handle.journal, handle.staging);
            else gapfiles::removeFile(handle.staging);
        }
        unregisterStaged(handle.handle);
        handles.erase(found);
        return failed(refuse(ErrorCode::Internal, "cannot sync directory after replacing the file"));
    }
    if (replacedRes != gapfiles::PlaceResult::Done && !gapfiles::copyFileDurable(handle.staging, target)) {
        const std::string why = gapfiles::lastError();
        if (existedBefore) gapfiles::removeFile(backupFile);
        if (replaceJournal == handle.journal) {
            (void)writeJournal(handle, journalOf(handle, instanceId, "staged"));
        } else {
            gapfiles::removeFile(replaceJournal);
        }
        return failed(refuse(ErrorCode::Internal, "cannot replace the file: " + why));
    }

    const auto placedOpt = factsOf(target);
    const FileFacts placed = placedOpt.value_or(*staged);
    replaceEntry["state"] = "replaced";
    replaceEntry["device"] = placed.device;
    replaceEntry["inode"] = placed.inode;
    replaceEntry["size"] = placed.size;
    replaceEntry["mtimeMs"] = placed.mtimeMs;
    (void)gapfiles::writeFileDurable(replaceJournal, replaceEntry.dump());

    Ordered merged = metadataOf(row->metadata);
    if (!merged.is_object()) merged = Ordered::object();
    if (params.contains("metadata") && params["metadata"].is_object()) {
        const Ordered incoming = Ordered::parse(params["metadata"].dump(), nullptr, false);
        if (incoming.is_object()) {
            for (const auto& [k, v] : incoming.items()) merged[k] = v;
        }
    }
    std::optional<double> duration;
    if (const auto it = params.find("duration"); it != params.end() && it->is_number()) {
        const double value = it->get<double>();
        if (std::isfinite(value) && value >= 0.0) duration = value;
    } else if (const auto metaDur = merged.find("duration"); metaDur != merged.end() && metaDur->is_number()) {
        const double value = metaDur->get<double>();
        if (std::isfinite(value) && value >= 0.0) duration = value;
    }
    const std::string metadata = withFingerprint(merged, placed, hashes->partial).dump();

    bool written = false;
    bool changed = false;
    {
        Transaction tx(db.get());
        written = tx.open();
        if (written) {
            if (duration) {
                Statement update(db.get(), "UPDATE nodetool_assets SET size = ?, duration = ?, metadata = ?, content_hash = NULL, updated_at = ? "
                                           "WHERE id = ? AND user_id = ?");
                written = update.integer(static_cast<std::int64_t>(placed.size)).realOrNull(duration).text(metadata).text(updatedAt)
                              .text(resolvedId).text(request.userId).done();
            } else {
                Statement update(db.get(), "UPDATE nodetool_assets SET size = ?, metadata = ?, content_hash = NULL, updated_at = ? "
                                           "WHERE id = ? AND user_id = ?");
                written = update.integer(static_cast<std::int64_t>(placed.size)).text(metadata).text(updatedAt)
                              .text(resolvedId).text(request.userId).done();
            }
            changed = written && sqlite3_changes(db.get()) > 0;
            if (changed) {
                written = tx.commit();
            }
        }
    }
    if (!written || !changed) {
        const bool restored = rollbackTarget(placedOpt);
        if (restored) {
            if (existedBefore) gapfiles::removeFile(backupFile);
            if (replaceJournal != handle.journal) gapfiles::removeFile(replaceJournal);
            dropHandleFiles(handle.journal, handle.staging);
        } else {
            // Retain backup and replacement journal so next startup recovery can retry restoration.
            if (replaceJournal != handle.journal) dropHandleFiles(handle.journal, handle.staging);
            else gapfiles::removeFile(handle.staging);
        }
        unregisterStaged(handle.handle);
        handles.erase(found);
        if (!written) return failed(refuse(ErrorCode::Internal, "the asset row was not written"));
        return failed(refuse(ErrorCode::NotFound, "Asset not found"));
    }
    if (existedBefore) gapfiles::removeFile(backupFile);
    if (replaceJournal != handle.journal) gapfiles::removeFile(replaceJournal);
    dropHandleFiles(handle.journal, handle.staging);
    unregisterStaged(handle.handle);
    handles.erase(found);
    return assetOutcome(resolvedId, row->projectId, wire::Change::Updated, updatedAt, request.userId);
}

// assets.rescan: reconcile indexed project asset rows against the files on disk,
// updating size/fingerprint when files changed in place and optionally pruning missing rows.
GapOutcome GapStore::Shared::rescanAssets(const GapRequest& request) {
    const Json& params = request.params;
    const std::string projectId = stringOf(params, "projectId");
    if (projectId.empty()) return failed(refuse(ErrorCode::Validation, "assets.rescan needs a projectId"));
    if (!Limit::of(params).covers(request.userId, projectId)) return failed(outsideScope("Project " + projectId));
    const auto folder = folderOf(db.get(), request.userId, projectId);
    if (!folder) return failed(refuse(ErrorCode::NotFound, "This project has no folder on this computer."));
    const bool pruneMissing = params.contains("pruneMissing") && params["pruneMissing"].is_boolean() && params["pruneMissing"].get<bool>();

    struct Entry {
        std::string id;
        std::string workspacePath;
        std::int64_t size = 0;
        std::string metadata;
        std::string updatedAt;
    };
    std::vector<Entry> rows;
    {
        Statement q(db.get(),
                    "SELECT id, workspace_path, COALESCE(size, 0), COALESCE(metadata, '{}'), COALESCE(updated_at, '') "
                    "FROM nodetool_assets WHERE user_id = ? AND project_id = ? AND workspace_path IS NOT NULL AND content_type != 'folder'");
        q.text(request.userId).text(projectId);
        while (q.row()) {
            Entry e;
            e.id = q.columnText(0);
            e.workspacePath = q.columnText(1);
            try { e.size = std::stoll(q.columnText(2)); } catch (...) { e.size = 0; }
            e.metadata = q.columnText(3);
            e.updatedAt = q.columnText(4);
            if (!e.id.empty() && !e.workspacePath.empty()) rows.push_back(std::move(e));
        }
    }

    int updated = 0;
    int missing = 0;
    int pruned = 0;
    int errors = 0;
    GapOutcome out;
    for (const auto& entry : rows) {
        const auto stored = pathUnder(folder->folder, entry.workspacePath);
        if (!stored) {
            ++errors;
            continue;
        }
        // FS-15: distinguish confirmed absence (ENOENT/ENOTDIR) from permission, I/O,
        // ELOOP, or symlink/non-regular errors so pruneMissing never deletes rows on
        // indeterminate filesystem errors.
        const InsideResult checked = fileInsideChecked(folder->folder, *stored);
        if (checked.status == InsideStatus::Error || checked.status == InsideStatus::Outside) {
            ++errors;
            continue;
        }
        if (checked.status == InsideStatus::NotFound) {
            ++missing;
            if (pruneMissing) {
                Statement del(db.get(), "DELETE FROM nodetool_assets WHERE id = ? AND user_id = ?");
                if (del.text(entry.id).text(request.userId).done()) {
                    ++pruned;
                    out.events.push_back(eventOf("asset", entry.id, projectId, wire::Change::Deleted, nowIso(), request.userId));
                }
            }
            continue;
        }
        const gapfiles::FileFactsResult factRes = gapfiles::factsOfChecked(checked.path);
        if (factRes.status == gapfiles::FileFactsStatus::NotFound) {
            ++missing;
            if (pruneMissing) {
                Statement del(db.get(), "DELETE FROM nodetool_assets WHERE id = ? AND user_id = ?");
                if (del.text(entry.id).text(request.userId).done()) {
                    ++pruned;
                    out.events.push_back(eventOf("asset", entry.id, projectId, wire::Change::Deleted, nowIso(), request.userId));
                }
            }
            continue;
        }
        if (factRes.status != gapfiles::FileFactsStatus::Ok || !factRes.facts.regular) {
            ++errors;
            continue;
        }
        const FileFacts& facts = factRes.facts;
        const Ordered meta = metadataOf(entry.metadata);
        std::optional<double> storedMtime;
        if (meta.is_object()) {
            if (const auto it = meta.find("workspace_mtime"); it != meta.end() && it->is_number()) {
                storedMtime = it->get<double>();
            } else if (const auto pf = meta.find("project_file"); pf != meta.end() && pf->is_object()) {
                if (const auto m = pf->find("mtime_ms"); m != pf->end() && m->is_number()) {
                    storedMtime = m->get<double>();
                }
            }
        }
        if (static_cast<std::int64_t>(facts.size) == entry.size && storedMtime && *storedMtime == facts.mtimeMs) continue;
        const auto hashes = hashesOf(checked.path, facts.size);
        if (!hashes) continue;
        const std::string nextMeta = withFingerprint(meta, facts, hashes->partial).dump();
        const std::string updatedAt = nextIsoAfter(entry.updatedAt);
        Statement up(db.get(), "UPDATE nodetool_assets SET size = ?, metadata = ?, content_hash = NULL, updated_at = ? "
                               "WHERE id = ? AND user_id = ?");
        if (up.integer(static_cast<std::int64_t>(facts.size)).text(nextMeta).text(updatedAt).text(entry.id).text(request.userId).done()) {
            ++updated;
            out.events.push_back(eventOf("asset", entry.id, projectId, wire::Change::Updated, updatedAt, request.userId));
        }
    }
    out.result = {{"updated", updated}, {"missing", missing}, {"pruned", pruned}, {"errors", errors}, {"total", static_cast<int>(rows.size())}};
    return out;
}

// projects.create (packages/websocket/src/trpc/routers/projects.ts,
// ensureProjectFolder): the row, a new folder, its workspace row and manifest.
GapOutcome GapStore::Shared::createProject(const GapRequest& request) {
    const Json& params = request.params;
    const std::string name = stringOf(params, "name");
    if (trimmed(name).empty()) return failed(refuse(ErrorCode::Validation, "projects.create needs a name"));
    // A new project is in no list of granted projects.
    if (!Limit::of(params).all) return failed(outsideScope("A new project"));
    std::string id = stringOf(params, "id");
    if (id.empty()) id = transport::randomHex32();
    const auto answer = [&id] {
        GapOutcome out;
        out.payloadProcedure = "projects.get";
        out.payloadInput = Json{{"id", id}}.dump();
        return out;
    };
    const std::string now = nowIso();
    {
        Statement insert(db.get(), "INSERT INTO projects (id, user_id, name, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) "
                                   "ON CONFLICT DO NOTHING");
        if (!insert.text(id).text(request.userId).text(name).text(stringOf(params, "kind")).text(now).text(now).done()) {
            return failed(refuse(ErrorCode::Internal, "the project row was not written"));
        }
    }
    if (sqlite3_changes(db.get()) == 0) {
        // The caller's own id answers with the row that is there. Another
        // owner's id answers as a missing one does.
        Statement owner(db.get(), "SELECT user_id FROM projects WHERE id = ?");
        if (owner.text(id).row() && owner.columnText(0) == request.userId) return answer();
        return failed(refuse(ErrorCode::NotFound, "Project not found"));
    }
    const auto undo = [&](const std::string& workspaceId, const fs::path& folder) {
        if (!workspaceId.empty()) {
            Statement removeRow(db.get(), "DELETE FROM nodetool_workspaces WHERE id = ?");
            (void)removeRow.text(workspaceId).done();
        }
        Statement removeProject(db.get(), "DELETE FROM projects WHERE id = ? AND user_id = ?");
        (void)removeProject.text(id).text(request.userId).done();
        std::error_code ec;
        if (!folder.empty()) fs::remove_all(folder, ec);
    };

    // The parent: the location the caller chose, else the PROJECTS_DIR setting
    // of the user, else the environment, else ~/NodeTool.
    std::error_code ec;
    fs::path parent = wire::pathFromUtf8(stringOf(params, "location"));
    const bool chosen = !parent.empty();
    if (!chosen) {
        Statement setting(db.get(), "SELECT value FROM nodetool_settings WHERE user_id = ? AND key = 'PROJECTS_DIR'");
        std::string configured = setting.text(request.userId).row() ? trimmed(setting.columnText(0)) : std::string();
        const bool fromUser = !configured.empty();
        if (configured.empty()) {
            // The daemon never changes its environment.
            configured = wire::envUtf8("PROJECTS_DIR");
            if (configured.empty()) configured = "~/NodeTool";
        }
        if (configured.starts_with("~")) configured = wire::pathUtf8(gapfiles::userHome()) + configured.substr(1);
        parent = wire::pathFromUtf8(configured);
        if (!fromUser) fs::create_directories(parent, ec);
    }
    if (!parent.is_absolute() || !fs::is_directory(parent, ec) || !gapfiles::writableDirectory(parent)) {
        undo({}, {});
        return failed(refuse(ErrorCode::Validation, chosen ? "The location is not a writable folder" : "The projects folder is not a writable folder",
                             {{"path", wire::pathUtf8(parent)}}));
    }
    // claimLocalFolder: " 2", " 3" when the name is taken on disk or by a row.
    fs::path folder;
    const std::string base = folderNameOf(name);
    for (int n = 1; n <= kMaxFolderSuffix && folder.empty(); ++n) {
        const fs::path path = parent / wire::pathFromUtf8(n == 1 ? base : base + " " + std::to_string(n));
        Statement takenRow(db.get(), "SELECT 1 FROM nodetool_workspaces WHERE path = ? LIMIT 1");
        if (takenRow.text(wire::pathUtf8(path)).row()) continue;
        const Created made = gapfiles::makeDirectory(path);
        if (made == Created::Done) folder = path;
        else if (made != Created::Exists) break;
    }
    if (folder.empty()) {
        undo({}, {});
        return failed(refuse(ErrorCode::Internal, "the project folder was not made: " + gapfiles::lastError()));
    }
    const std::string workspaceId = transport::randomHex32();
    Statement workspace(db.get(), "INSERT INTO nodetool_workspaces (id, user_id, name, path, is_default, created_at, updated_at, project_id, origin) "
                                  "VALUES (?, ?, ?, ?, 0, ?, ?, ?, 'created')");
    // JSON.stringify(value, null, 2) plus a newline, as the server writes both files.
    const Ordered manifest = {{"format", "nodetool.project"}, {"version", 1}, {"id", id}, {"name", name}};
    const Ordered created = {{"format", "nodetool.folder-created"}, {"version", 1}, {"project_id", id}};
    fs::create_directories(folder / ".nodetool", ec);
    Statement claim(db.get(), "UPDATE projects SET workspace_id = ? WHERE id = ? AND user_id = ? AND workspace_id IS NULL");
    if (!workspace.text(workspaceId).text(request.userId).text(name).text(wire::pathUtf8(folder)).text(now).text(now).text(id).done() ||
        !writeFileAtomic(folder / ".nodetool" / "project.json", manifest.dump(2) + "\n") ||
        !writeFileAtomic(folder / ".nodetool" / "created.json", created.dump(2) + "\n") ||
        !claim.text(workspaceId).text(id).text(request.userId).done() || sqlite3_changes(db.get()) == 0) {
        undo(workspaceId, folder);
        return failed(refuse(ErrorCode::Internal, "the project folder was not recorded"));
    }
    GapOutcome out = answer();
    out.events.push_back(eventOf("project", id, id, wire::Change::Created, now, request.userId));
    return out;
}

namespace {

bool isHex12Prefix(std::string_view value) noexcept {
    if (value.size() != 12U) return false;
    for (const char c : value) {
        const bool ok = (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f');
        if (!ok) return false;
    }
    return true;
}

std::string nextPrefixBound(std::string value) {
    while (!value.empty()) {
        unsigned char& last = reinterpret_cast<unsigned char&>(value.back());
        if (last < 0xFFU) {
            ++last;
            return value;
        }
        value.pop_back();
    }
    return {};
}

bool entryExists(const fs::path& path) {
    std::error_code ec;
    return fs::symlink_status(path, ec).type() != fs::file_type::not_found && !ec;
}

// The folder has the record that NodeTool made it for this project (isFolderMarkedCreated).
bool markedCreated(const fs::path& folder, const std::string& projectId) {
    std::error_code ec;
    const fs::path markDir = folder / ".nodetool";
    const fs::path markFile = markDir / "created.json";
    if (fs::is_symlink(fs::symlink_status(markDir, ec)) || ec) return false;
    if (fs::is_symlink(fs::symlink_status(markFile, ec)) || ec) return false;
    std::ifstream in(markFile, std::ios::binary);
    if (!in) return false;
    std::ostringstream content;
    content << in.rdbuf();
    const Json mark = Json::parse(content.str(), nullptr, false);
    return mark.is_object() && stringOf(mark, "format") == "nodetool.folder-created" && stringOf(mark, "project_id") == projectId;
}

// The managed workspace folder of the user (getManagedWorkspaceDir of the config), which is never trashed.
fs::path managedRoot(const fs::path& database, const std::string& userId) {
    std::string segment;
    for (const char c : userId) {
        const bool safe = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-';
        segment += safe ? c : '_';
    }
    if (const auto dots = segment.find_first_not_of('.'); dots != 0 && !segment.empty()) {
        segment = "_" + (dots == std::string::npos ? std::string() : segment.substr(dots));
    }
    if (segment.empty()) segment = "default";
    const std::string configured = wire::envUtf8("NODETOOL_WORKSPACES_DIR");
    return (configured.empty() ? database.parent_path() / "workspaces" : wire::pathFromUtf8(configured)) / segment;
}

fs::path projectsDirForUser(sqlite3* db, const std::string& userId) {
    std::string configured;
    {
        Statement setting(db, "SELECT value FROM nodetool_settings WHERE user_id = ? AND key = 'PROJECTS_DIR'");
        if (setting.text(userId).row()) configured = setting.columnText(0);
    }
    if (configured.find_first_not_of(" \t\r\n") == std::string::npos) configured = wire::envUtf8("PROJECTS_DIR");
    if (configured.empty()) configured = "~/NodeTool";
    if (configured.starts_with("~")) configured = wire::pathUtf8(gapfiles::userHome()) + configured.substr(1);
    return wire::pathFromUtf8(configured);
}

template <typename Names>
std::optional<fs::path> renameInto(const fs::path& folder, const fs::path& directory, Names names) {
    for (int attempt = 1; attempt <= 1000; ++attempt) {
        const fs::path target = directory / wire::pathFromUtf8(names(attempt));
        if (entryExists(target)) continue;
        std::error_code ec;
        fs::rename(folder, target, ec);
        return ec ? std::nullopt : std::optional<fs::path>(target);
    }
    return std::nullopt;
}

std::tm localNow() {
    const std::time_t now = std::time(nullptr);
    std::tm local{};
#ifdef _WIN32
    (void)localtime_s(&local, &now);
#else
    (void)localtime_r(&now, &local);
#endif
    return local;
}

std::string formatStamp(const char* format) {
    const std::tm local = localNow();
    std::array<char, 32> out{};
    const std::size_t size = std::strftime(out.data(), out.size(), format, &local);
    return std::string(out.data(), size);
}

#if !defined(__APPLE__) && !defined(_WIN32)
std::string encodedPath(const std::string& path) {
    std::string out;
    for (const unsigned char c : path) {
        const bool plain = (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '/' ||
                           std::string_view("-_.!~*'()").find(static_cast<char>(c)) != std::string_view::npos;
        if (plain) {
            out += static_cast<char>(c);
        } else {
            std::array<char, 4> hex{};
            (void)std::snprintf(hex.data(), hex.size(), "%%%02X", c);
            out += hex.data();
        }
    }
    return out;
}
#endif

std::optional<fs::path> moveToOsTrash(const fs::path& folder) {
    const std::string name = wire::pathUtf8(folder.filename());
    const auto numbered = [&](int attempt) { return attempt == 1 ? name : name + " " + std::to_string(attempt); };
#if defined(__APPLE__)
    const fs::path trash = gapfiles::userHome() / ".Trash";
    if (!entryExists(trash)) return std::nullopt;
    return renameInto(folder, trash, numbered);
#elif defined(_WIN32)
    (void)numbered;
    return std::nullopt;
#else
    std::string dataHome = wire::envUtf8("XDG_DATA_HOME");
    const fs::path trash = (dataHome.find_first_not_of(" \t\r\n") == std::string::npos ? gapfiles::userHome() / ".local" / "share"
                                                                                        : wire::pathFromUtf8(dataHome)) / "Trash";
    std::error_code ec;
    fs::create_directories(trash / "files", ec);
    fs::create_directories(trash / "info", ec);
    const std::string record = "[Trash Info]\nPath=" + encodedPath(wire::pathUtf8(folder)) + "\nDeletionDate=" + formatStamp("%Y-%m-%dT%H:%M:%S") + "\n";
    for (int attempt = 1; attempt <= 1000; ++attempt) {
        const std::string candidate = numbered(attempt);
        const fs::path info = trash / "info" / wire::pathFromUtf8(candidate + ".trashinfo");
        const auto made = gapfiles::createExclusive(info);
        if (made == gapfiles::Created::Exists) continue;
        if (made == gapfiles::Created::Failed) return std::nullopt;
        const fs::path target = trash / "files" / wire::pathFromUtf8(candidate);
        if (entryExists(target)) {
            gapfiles::removeFile(info);
            continue;
        }
        if (!writeFileAtomic(info, record)) {
            gapfiles::removeFile(info);
            return std::nullopt;
        }
        fs::rename(folder, target, ec);
        if (ec) {
            gapfiles::removeFile(info);
            return std::nullopt;
        }
        return target;
    }
    return std::nullopt;
#endif
}

} // namespace

// projects.disposeFolder (T13-7): applies the managed/adopted folder disposal
// policy for a project being deleted (before or right after tombstoning, prior
// to deleting the project/workspace rows). Gated under projects.create.v1.
GapOutcome GapStore::Shared::disposeProjectFolder(const GapRequest& request) {
    const Json& params = request.params;
    const std::string rawId = stringOf(params, "id");
    if (rawId.empty()) return failed(refuse(ErrorCode::Validation, "projects.disposeFolder needs an id"));
    if (rawId == "default" || rawId == "personal:" + request.userId) {
        return failed(refuse(ErrorCode::Validation, "Personal cannot be deleted"));
    }

    std::string projectId;
    std::string kind;
    std::optional<std::string> workspaceId;
    std::optional<std::string> deletedAt;
    {
        Statement exact(db.get(), "SELECT id, kind, workspace_id, deleted_at FROM projects WHERE id = ? AND user_id = ? LIMIT 1");
        if (exact.text(rawId).text(request.userId).row()) {
            projectId = exact.columnText(0);
            kind = exact.columnText(1);
            workspaceId = exact.column(2);
            deletedAt = exact.column(3);
        } else if (isHex12Prefix(rawId)) {
            const std::string upper = nextPrefixBound(rawId);
            Statement pref(db.get(), "SELECT id, kind, workspace_id, deleted_at FROM projects WHERE user_id = ? AND id >= ? AND id < ? LIMIT 2");
            pref.text(request.userId).text(rawId).text(upper);
            if (pref.row()) {
                projectId = pref.columnText(0);
                kind = pref.columnText(1);
                workspaceId = pref.column(2);
                deletedAt = pref.column(3);
                if (pref.row()) {
                    return failed(refuse(ErrorCode::Validation, "project id prefix " + rawId + " is ambiguous"));
                }
            }
        }
    }
    if (projectId.empty()) return failed(refuse(ErrorCode::NotFound, "Project not found"));
    if (kind == "personal") return failed(refuse(ErrorCode::Validation, "Personal cannot be deleted"));
    if (!Limit::of(params).covers(request.userId, projectId)) return failed(outsideScope("The project"));

    const bool tombstoned = deletedAt.has_value() && !deletedAt->empty();
    const auto cleanupWorkspaceRows = [&]() {
        // T13P2-7: once the project is tombstoned (projects.deleted_at committed by caller's
        // atomic DB delete tx), remove its nodetool_workspaces rows and clear workspace_id
        // after folder disposal so a failed DB delete never leaves a live project without its folder.
        if (!tombstoned) return;
        Statement delWs(db.get(), "DELETE FROM nodetool_workspaces WHERE user_id = ? AND project_id = ?");
        (void)delWs.text(request.userId).text(projectId).done();
        Statement clrProj(db.get(), "UPDATE projects SET workspace_id = NULL WHERE id = ? AND user_id = ?");
        (void)clrProj.text(projectId).text(request.userId).done();
    };

    const auto replyWith = [&](const char* action, const fs::path& path, bool disposeSucceeded = true) {
        if (disposeSucceeded) cleanupWorkspaceRows();
        GapOutcome out;
        out.result = {{"folder", {{"action", action}, {"path", path.empty() ? Json(nullptr) : Json(wire::pathUtf8(path))}}}};
        return out;
    };

    if (!workspaceId || workspaceId->empty()) return replyWith("none", {});

    std::string wsProjectId;
    std::string wsPath;
    std::string wsOrigin;
    std::int64_t wsIsDefault = 0;
    {
        Statement ws(db.get(), "SELECT project_id, path, origin, is_default FROM nodetool_workspaces WHERE id = ? AND user_id = ? LIMIT 1");
        if (!ws.text(*workspaceId).text(request.userId).row()) return replyWith("none", {});
        wsProjectId = ws.columnText(0);
        wsPath = ws.columnText(1);
        wsOrigin = ws.columnText(2);
        const std::string defStr = ws.columnText(3);
        wsIsDefault = (!defStr.empty() && defStr != "0") ? 1 : 0;
    }
    if (wsProjectId != projectId) return replyWith("none", {});

    const fs::path folder = wire::pathFromUtf8(wsPath);
    std::error_code ec;
    const fs::file_status symStatus = fs::symlink_status(folder, ec);
    if (!folder.is_absolute() || ec || symStatus.type() == fs::file_type::not_found) {
        return replyWith("none", {});
    }
    // T13P2-6: verify no raw component is `.` / `..` or a symlink/reparse point before
    // trashing or touching .nodetool so neither symlinked parents nor `symlink/..` can redirect deletion.
    if (fs::is_symlink(symStatus) || !gapfiles::hasNoSymlinkAncestor(folder)) {
        return replyWith("kept", folder);
    }
    if (!fs::is_directory(symStatus)) return replyWith("none", {});

    std::error_code canEc1;
    std::error_code canEc2;
    const fs::path canonFolder = fs::weakly_canonical(folder, canEc1);
    const fs::path canonManaged = fs::weakly_canonical(managedRoot(database, request.userId), canEc2);
    const bool isManagedRoot = (!canEc1 && !canEc2) ? (canonFolder == canonManaged) : (folder == managedRoot(database, request.userId));

    const bool made = wsOrigin == "created" && wsIsDefault == 0 && !isManagedRoot && markedCreated(folder, projectId);
    if (!made) {
        // A folder the user brought stays. Only the folder NodeTool keeps in it goes (O_NOFOLLOW walk).
        // T13P2-7: retain nodetool_workspaces row if .nodetool cleanup failed so a retry can still dispose it.
        const bool cleaned = gapfiles::removeChildDirNoFollow(folder, ".nodetool");
        return replyWith("kept", folder, cleaned);
    }

    if (const auto trashed = moveToOsTrash(folder)) return replyWith("trashed", *trashed);
    const fs::path aside = projectsDirForUser(db.get(), request.userId) / ".trash";
    fs::create_directories(aside, ec);
    const std::string name = wire::pathUtf8(folder.filename()) + "-" + formatStamp("%Y%m%d-%H%M%S");
    auto moved = renameInto(folder, aside, [&](int attempt) { return attempt == 1 ? name : name + "-" + std::to_string(attempt); });
    if (!moved && folder.has_parent_path()) {
        // Cross-mount folders (for example temporary work directories on Linux containers)
        // cannot rename(2) into projectsDirForUser/.trash (EXDEV); fall back to a same-mount
        // .trash sibling beside the created folder.
        const fs::path siblingAside = folder.parent_path() / ".trash";
        ec.clear();
        fs::create_directories(siblingAside, ec);
        if (!ec) {
            moved = renameInto(folder, siblingAside, [&](int attempt) { return attempt == 1 ? name : name + "-" + std::to_string(attempt); });
        }
    }
    return moved ? replyWith("moved_aside", *moved) : replyWith("trash_failed", folder, false);
}

// ---- lifetime --------------------------------------------------------------

GapStore::GapStore(std::shared_ptr<Shared> shared, std::jthread worker)
    : m_shared(std::move(shared)), m_worker(std::move(worker)) {}

Result<std::unique_ptr<GapStore>> GapStore::open(Options options) {
    sqlite3* raw = nullptr;
    const int opened = sqlite3_open_v2(wire::pathUtf8(options.database).c_str(), &raw, SQLITE_OPEN_READWRITE, nullptr);
    Db db(raw);
    if (opened != SQLITE_OK) return Error{Errc::Internal, "the gap store cannot open the database", {}};
    (void)sqlite3_busy_timeout(db.get(), 30000);
    (void)exec(db.get(), "PRAGMA journal_mode = WAL");
    (void)exec(db.get(), "PRAGMA synchronous = NORMAL");
    recover(db.get());

    // Shared with the worker thread, which can outlive this call's frame.
    auto shared = std::make_shared<Shared>();
    shared->db = std::move(db);
    shared->database = options.database;
    shared->instanceId = std::move(options.instanceId);
    shared->assetsDir = options.database.parent_path() / "assets";
    // Owned by the GapStore, which joins it in shutdown().
    std::jthread worker([shared] {
        while (true) {
            std::function<void()> job;
            {
                std::unique_lock lock(shared->mutex);
                shared->wake.wait(lock, [&] { return shared->stopping || !shared->jobs.empty(); });
                if (shared->jobs.empty()) break;
                job = std::move(shared->jobs.front());
                shared->jobs.pop_front();
            }
            job();
        }
        // Every SQLite handle is closed before the daemon releases writer.lock.
        shared->db.reset();
        {
            std::lock_guard lock(shared->mutex);
            shared->ended = true;
        }
        shared->endedSignal.notify_all();
    });
    return std::make_unique<GapStore>(std::move(shared), std::move(worker));
}

GapStore::~GapStore() { (void)shutdown(std::chrono::steady_clock::now() + std::chrono::seconds(10)); }

bool GapStore::serves(std::string_view method) noexcept {
    return method == "assets.updateMetadata" || method == "assets.stage" || method == "assets.import" ||
           method == "assets.discard" || method == "assets.localPath" || method == "assets.replaceBytes" ||
           method == "assets.rescan" ||
           method == "assets.createFolder" || method == "assets.delete" || method == "assets.relinkExternal" ||
           method == "projects.create" || method == "projects.disposeFolder";
}

std::string GapStore::keyOf(std::string_view method, const nlohmann::json& params) {
    if (method == "assets.updateMetadata" || method == "assets.replaceBytes" || method == "assets.localPath" || method == "assets.delete" ||
        method == "assets.relinkExternal") {
        return "asset:" + stringOf(params, "id");
    }
    if (method == "assets.rescan") return "asset:rescan:" + stringOf(params, "projectId");
    // Two folders of one name in one directory: the second sees the first.
    if (method == "assets.createFolder") return "asset:folder:" + stringOf(params, "projectId");
    // A discard runs under the key of the import of its handle, so the two are ordered.
    if (method == "assets.import" || method == "assets.discard") return "asset:" + stringOf(params, "handle");
    if (method == "projects.create" || method == "projects.disposeFolder") return "project:" + stringOf(params, "id");
    return "asset:stage";
}

void GapStore::submit(GapRequest request, std::function<void(GapOutcome)> done) {
    // The closure holds the shared state, never this object (rule 12).
    m_shared->post([weak = std::weak_ptr<Shared>(m_shared), request = std::move(request), done = std::move(done)] {
        if (const auto shared = weak.lock()) done(shared->run(request));
    });
}

void GapStore::connectionClosed(std::uint64_t connection) {
    m_shared->post([weak = std::weak_ptr<Shared>(m_shared), connection] {
        const auto shared = weak.lock();
        if (!shared) return;
        for (auto it = shared->handles.begin(); it != shared->handles.end();) {
            if (it->second.connection != connection) {
                ++it;
                continue;
            }
            dropHandleFiles(it->second.journal, it->second.staging);
            shared->unregisterStaged(it->first);
            it = shared->handles.erase(it);
        }
    });
}

std::optional<GapStore::StagedHandleInfo> GapStore::lookupStaged(std::string_view handle) const {
    std::lock_guard lock(m_shared->stagedMutex);
    const auto it = m_shared->stagedRegistry.find(std::string(handle));
    if (it == m_shared->stagedRegistry.end()) return std::nullopt;
    return it->second;
}

void GapStore::consumeStaged(std::string handle) {
    m_shared->unregisterStaged(handle);
    m_shared->post([weak = std::weak_ptr<Shared>(m_shared), handle = std::move(handle)] {
        const auto shared = weak.lock();
        if (!shared) return;
        shared->handles.erase(handle);
    });
}

filebatch::StagedRegistry GapStore::stagedRegistry() const {
    std::weak_ptr<Shared> weak = m_shared;
    filebatch::StagedRegistry reg;
    reg.lookup = [weak](std::string_view handle) -> std::optional<filebatch::StagedRef> {
        const auto shared = weak.lock();
        if (!shared) return std::nullopt;
        std::lock_guard lock(shared->stagedMutex);
        const auto it = shared->stagedRegistry.find(std::string(handle));
        if (it == shared->stagedRegistry.end()) return std::nullopt;
        return filebatch::StagedRef{it->second.userId, it->second.folder, it->second.staging, it->second.journal,
                                    it->second.folderIdentity};
    };
    reg.consume = [weak](std::string handle) {
        const auto shared = weak.lock();
        if (!shared) return;
        shared->unregisterStaged(handle);
        shared->post([weak, handle = std::move(handle)] {
            const auto inner = weak.lock();
            if (!inner) return;
            inner->handles.erase(handle);
        });
    };
    return reg;
}

void GapStore::refuseExclusiveRename(bool refuseIt) {
    m_shared->post([weak = std::weak_ptr<Shared>(m_shared), refuseIt] {
        if (const auto shared = weak.lock()) shared->refuseRename = refuseIt;
    });
}

void GapStore::crashImportAt(ImportCrash point) {
    m_shared->post([weak = std::weak_ptr<Shared>(m_shared), point] {
        if (const auto shared = weak.lock()) shared->crashAt = point;
    });
}

ShutdownStatus GapStore::shutdown(std::chrono::steady_clock::time_point deadline) {
    std::unique_lock lock(m_shared->mutex);
    m_shared->stopping = true;
    m_shared->wake.notify_all();
    if (!m_shared->endedSignal.wait_until(lock, deadline, [&] { return m_shared->ended; })) return ShutdownStatus::TimedOut;
    lock.unlock();
    if (m_worker.joinable()) m_worker.join();
    return ShutdownStatus::Complete;
}

} // namespace nodetool::daemon::server
