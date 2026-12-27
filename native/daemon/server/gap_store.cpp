#include "gap_store.h"

#include "asset_directories.h"
#include "asset_manage.h"
#include "document_live_store.h"
#include "asset_reference_store.h"
#include "folder_lock.h"
#include "gap_files.h"
#include "gap_names.h"
#include "store_common.h"
#include "unicode_nfc.h"

#include "nodetool/daemon/transport.h"
#include "nodetool/daemon/wire/paths.h"
#include "nodetool/protocol/refs.h"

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
#include <limits>
#include <map>
#include <mutex>
#include <set>
#include <sstream>
#include <thread>
#include <utility>
#if !defined(_WIN32)
#include <unistd.h>
#endif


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
constexpr std::int64_t kCopyGraceMs = 10000;
constexpr std::string_view kImportReceiptKind = "__asset_import_receipt__";
constexpr std::string_view kAssetOpCommitKind = "__asset_op_commit__";
constexpr std::int64_t kImportReceiptsKeptPerUser = 256;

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

// One pass over a regular file opened directly beneath a pinned directory handle (O_NOFOLLOW).
std::optional<Hashes> hashesOfEntry(const gapfiles::PinnedDir& dir, std::string_view name, FileFacts* outFacts) {
    FileFacts facts{};
    const auto statRes = dir.statEntry(name);
    if (statRes.status != gapfiles::FileFactsStatus::Ok || !statRes.facts.regular) return std::nullopt;
    const std::uint64_t expectedSize = statRes.facts.size;
    const std::uint64_t headEnd = std::min<std::uint64_t>(expectedSize, kPartialHashSpan);
    const std::uint64_t tailStart =
        std::max<std::uint64_t>(headEnd, expectedSize > kPartialHashSpan ? expectedSize - kPartialHashSpan : 0);
    Sha256 full;
    Sha256 partial;
    std::uint64_t offset = 0;
    const bool whole = dir.readRegularFileChunks(
        name,
        [&](const char* data, std::size_t count) {
            full.update(data, count);
            const std::uint64_t end = offset + count;
            if (offset < headEnd) partial.update(data, std::min(end, headEnd) - offset);
            if (end > tailStart && tailStart < expectedSize) {
                const std::uint64_t from = std::max(offset, tailStart);
                partial.update(data + (from - offset), end - from);
            }
            offset = end;
        },
        &facts);
    if (!whole || !facts.regular || offset != expectedSize || facts.size != expectedSize) return std::nullopt;
    const std::string suffix = ":" + std::to_string(expectedSize);
    partial.update(suffix.data(), suffix.size());
    if (outFacts != nullptr) *outFacts = facts;
    return Hashes{full.hex(), partial.hex()};
}

// Fast partial hash matching hashesOf().partial and partialContentHashOfFile:
// reads only the first and last kPartialHashSpan bytes plus ":<size>".
std::optional<std::string> partialHashOf(const fs::path& path, std::uint64_t size) {
    std::ifstream in(path, std::ios::binary);
    if (!in) return std::nullopt;
    const std::uint64_t headEnd = std::min<std::uint64_t>(size, kPartialHashSpan);
    const std::uint64_t tailStart = std::max<std::uint64_t>(headEnd, size > kPartialHashSpan ? size - kPartialHashSpan : 0);
    Sha256 partial;
    std::array<char, 65536> buf{};
    const auto readSpan = [&](std::uint64_t count) -> bool {
        std::uint64_t remaining = count;
        while (remaining > 0) {
            const auto chunk = static_cast<std::streamsize>(std::min<std::uint64_t>(remaining, buf.size()));
            in.read(buf.data(), chunk);
            const std::streamsize got = in.gcount();
            if (got <= 0) return false;
            partial.update(buf.data(), static_cast<std::size_t>(got));
            remaining -= static_cast<std::uint64_t>(got);
        }
        return true;
    };
    if (headEnd > 0 && !readSpan(headEnd)) return std::nullopt;
    if (tailStart < size) {
        if (tailStart > headEnd) {
            in.seekg(static_cast<std::streamoff>(tailStart), std::ios::beg);
            if (!in) return std::nullopt;
        }
        if (!readSpan(size - tailStart)) return std::nullopt;
    }
    const std::string suffix = ":" + std::to_string(size);
    partial.update(suffix.data(), suffix.size());
    return partial.hex();
}

bool writeFileAtomic(const fs::path& path, const std::string& text) { return gapfiles::writeFileAtomic(path, text); }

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

// projectAssetFileStem of project-asset.ts, with Unicode NFC normalization and Unicode whitespace.
std::string fileStem(const std::string& name, const std::string& contentType) {
    const std::string extension = fileExtension(contentType);
    std::string cleaned = unicode::trimUnicode(withoutRefused(unicode::normalizeNfc(name)));
    const std::size_t dot = cleaned.rfind('.');
    if (dot != std::string::npos && dot > 0) {
        const std::string carried = lower(cleaned.substr(dot + 1));
        const std::string carriedType = normalizeContentType("", cleaned);
        if (carried == extension || (carriedType != "application/octet-stream" && fileExtension(carriedType) == extension)) {
            cleaned.resize(dot);
        }
    }
    // Each run of ECMAScript Unicode whitespace becomes one dash.
    const std::string dashed = unicode::replaceUnicodeWhitespaceWithDash(cleaned);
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
            m_failed = true;
            m_lastCode = SQLITE_ERROR;
        }
    }
    Statement(const Statement&) = delete;
    Statement& operator=(const Statement&) = delete;
    ~Statement() { (void)sqlite3_finalize(m_raw); }

    Statement& text(const std::string& value) {
        if (m_raw != nullptr &&
            sqlite3_bind_text(m_raw, ++m_index, value.c_str(), static_cast<int>(value.size()), SQLITE_TRANSIENT) != SQLITE_OK) {
            m_failed = true;
        }
        return *this;
    }
    Statement& textOrNull(const std::optional<std::string>& value) {
        if (value) return text(*value);
        if (m_raw != nullptr && sqlite3_bind_null(m_raw, ++m_index) != SQLITE_OK) m_failed = true;
        return *this;
    }
    Statement& integer(std::int64_t value) {
        if (m_raw != nullptr && sqlite3_bind_int64(m_raw, ++m_index, value) != SQLITE_OK) m_failed = true;
        return *this;
    }
    Statement& realOrNull(const std::optional<double>& value) {
        if (m_raw != nullptr) {
            const int rc = value ? sqlite3_bind_double(m_raw, ++m_index, *value) : sqlite3_bind_null(m_raw, ++m_index);
            if (rc != SQLITE_OK) m_failed = true;
        }
        return *this;
    }
    // SQLITE_ROW, SQLITE_DONE or an error code.
    int step() {
        if (m_raw == nullptr || m_failed) {
            m_failed = true;
            m_lastCode = SQLITE_ERROR;
            return SQLITE_ERROR;
        }
        m_lastCode = sqlite3_step(m_raw);
        if (m_lastCode != SQLITE_ROW && m_lastCode != SQLITE_DONE) m_failed = true;
        return m_lastCode;
    }
    bool row() { return step() == SQLITE_ROW; }
    bool done() { return step() == SQLITE_DONE; }
    [[nodiscard]] bool failed() const noexcept { return m_failed; }
    [[nodiscard]] int lastCode() const noexcept { return m_lastCode; }
    std::optional<std::string> column(int index) const {
        if (sqlite3_column_type(m_raw, index) == SQLITE_NULL) return std::nullopt;
        const auto* value = sqlite3_column_text(m_raw, index);
        // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): SQLite text is UTF-8 bytes
        return std::string(reinterpret_cast<const char*>(value), static_cast<std::size_t>(sqlite3_column_bytes(m_raw, index)));
    }
    std::string columnText(int index) const { return column(index).value_or(std::string()); }
    std::int64_t columnInt64(int index) const { return sqlite3_column_int64(m_raw, index); }

private:
    sqlite3_stmt* m_raw = nullptr;
    int m_index = 0;
    bool m_failed = false;
    int m_lastCode = SQLITE_OK;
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
    std::optional<std::string> parentId;
    bool favorite = false;
    std::optional<std::string> timelineId;
    std::optional<std::string> sketchDocumentId;
};

bool isShortPrefix12(std::string_view id) noexcept {
    if (id.size() != 12) return false;
    return std::all_of(id.begin(), id.end(), [](unsigned char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'); });
}

AssetRow assetRowFromStatement(const Statement& s) {
    return AssetRow{s.columnText(0), s.columnText(1), s.columnText(2), s.columnText(3),
                    s.column(4),     s.column(5),     s.column(6),     s.columnText(7),
                    s.column(8),     s.columnInt64(9) != 0, s.column(10), s.column(11)};
}

std::optional<AssetRow> findAsset(sqlite3* db, const std::string& userId, const std::string& id) {
    Statement query(db, "SELECT id, project_id, name, content_type, metadata, workspace_path, external_path, updated_at, "
                        "parent_id, COALESCE(favorite, 0), timeline_id, sketch_document_id "
                        "FROM nodetool_assets WHERE id = ? AND user_id = ?");
    if (query.text(id).text(userId).row()) {
        return assetRowFromStatement(query);
    }
    if (query.failed()) throw refuse(ErrorCode::Internal, std::string("failed to read asset: ") + sqlite3_errmsg(db));
    if (!isShortPrefix12(id)) return std::nullopt;
    std::string upper = id;
    upper.back() = static_cast<char>(upper.back() + 1);
    Statement prefix(db, "SELECT id, project_id, name, content_type, metadata, workspace_path, external_path, updated_at, "
                         "parent_id, COALESCE(favorite, 0), timeline_id, sketch_document_id "
                         "FROM nodetool_assets WHERE user_id = ? AND id >= ? AND id < ? LIMIT 2");
    prefix.text(userId).text(id).text(upper);
    if (!prefix.row()) {
        if (prefix.failed()) throw refuse(ErrorCode::Internal, std::string("failed to resolve asset prefix: ") + sqlite3_errmsg(db));
        return std::nullopt;
    }
    AssetRow first = assetRowFromStatement(prefix);
    if (prefix.row()) throw refuse(ErrorCode::Conflict, "ambiguous 12-character asset id prefix");
    if (prefix.failed()) throw refuse(ErrorCode::Internal, std::string("failed to resolve asset prefix: ") + sqlite3_errmsg(db));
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
constexpr std::array<std::string_view, 3> kExternalServerKeys{"external_size", "external_mtime", "collect_path"};
constexpr std::array<std::string_view, 2> kCopySourceKeys{"copied_from_asset_id", "copied_from_hash"};

Ordered stripAllServerOwnedKeys(const Ordered& metadata) {
    Ordered out = Ordered::object();
    if (!metadata.is_object()) return out;
    const auto isOwned = [](std::string_view key) noexcept {
        return std::find(kWorkspaceServerKeys.begin(), kWorkspaceServerKeys.end(), key) != kWorkspaceServerKeys.end() ||
               std::find(kExternalServerKeys.begin(), kExternalServerKeys.end(), key) != kExternalServerKeys.end() ||
               std::find(kCopySourceKeys.begin(), kCopySourceKeys.end(), key) != kCopySourceKeys.end();
    };
    for (const auto& [k, v] : metadata.items()) {
        if (!isOwned(k)) out[k] = v;
    }
    return out;
}

// keepFingerprint: `next` without any server-owned key (including external/collect reservation keys,
// CARBON-ASSET-CPP-7), then each workspace/copy owned key the row already has.
Ordered keepOwned(const Ordered& next, const Ordered& current, bool withCopyKeys) {
    Ordered merged = stripAllServerOwnedKeys(next);
    if (current.is_object()) {
        for (const std::string_view key : kWorkspaceServerKeys) {
            const std::string k(key);
            if (current.contains(k)) merged[k] = current[k];
        }
        if (withCopyKeys) {
            for (const std::string_view key : kCopySourceKeys) {
                const std::string k(key);
                if (current.contains(k)) merged[k] = current[k];
            }
        }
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

    // CARBON-ASSET-CPP-8: walk intermediate parent components via PinnedDir so a symlinked
    // or non-directory intermediate parent returns Outside/Error instead of confirmed NotFound.
    fs::path rel = path.lexically_relative(folder);
    if (rel.empty() || rel == "." || *rel.begin() == "..") {
        rel = path.lexically_relative(root);
    }
    if (rel.empty() || rel == "." || *rel.begin() == "..") {
        return {InsideStatus::Outside, {}};
    }
    std::vector<std::string> parts;
    for (const auto& part : rel) {
        const std::string name = wire::pathUtf8(part);
        if (name.empty() || name == ".") continue;
        if (name == "..") return {InsideStatus::Outside, {}};
        parts.push_back(name);
    }
    if (parts.empty()) return {InsideStatus::Outside, {}};

    const auto rootDir = gapfiles::PinnedDir::openNoFollow(root);
    if (!rootDir) return {InsideStatus::Error, {}};
    std::optional<gapfiles::PinnedDir> curDir = rootDir->duplicate();
    if (!curDir) return {InsideStatus::Error, {}};

    for (std::size_t i = 0; i + 1 < parts.size(); ++i) {
        const gapfiles::FileFactsResult parentStat = curDir->statEntry(parts[i]);
        if (parentStat.status == gapfiles::FileFactsStatus::NotFound) {
            return {InsideStatus::NotFound, {}};
        }
        if (parentStat.status == gapfiles::FileFactsStatus::Error) {
            return {InsideStatus::Error, {}};
        }
        auto nextDir = curDir->openChildDir(parts[i]);
        if (!nextDir) {
            // Existing intermediate entry is a symlink/reparse point or regular file (not a real directory).
            return {InsideStatus::Outside, {}};
        }
        curDir = std::move(nextDir);
    }

    const gapfiles::FileFactsResult factRes = curDir->statEntry(parts.back());
    if (factRes.status == gapfiles::FileFactsStatus::NotFound) {
        return {InsideStatus::NotFound, {}};
    }
    if (factRes.status == gapfiles::FileFactsStatus::Error) {
        return {InsideStatus::Error, {}};
    }
    if (!factRes.facts.regular) {
        return {InsideStatus::Outside, {}};
    }
    const fs::path leafPath = curDir->path() / wire::pathFromUtf8(parts.back());
    fs::path real = fs::canonical(leafPath, ec);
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

bool isSystemEntityMetadata(const Ordered& metadata) {
    if (!metadata.is_object()) return false;
    if (const auto top = metadata.find("system"); top != metadata.end() && top->is_boolean() && top->get<bool>()) {
        return true;
    }
    if (const auto marker = metadata.find("nodetool_entity"); marker != metadata.end() && marker->is_object()) {
        if (const auto sys = marker->find("system"); sys != marker->end() && sys->is_boolean() && sys->get<bool>()) {
            return true;
        }
    }
    return false;
}

std::optional<std::string> workspaceKey(const std::string& path) {
    std::string unified = path;
    std::replace(unified.begin(), unified.end(), '\\', '/');
    std::vector<std::string> parts;
    std::size_t start = 0;
    while (start <= unified.size()) {
        const std::size_t slash = std::min(unified.find('/', start), unified.size());
        const std::string part = unified.substr(start, slash - start);
        start = slash + 1;
        if (part.empty() || part == ".") continue;
        if (part == "..") {
            if (parts.empty()) return std::nullopt;
            parts.pop_back();
            continue;
        }
        if (lower(part) == ".nodetool") return std::nullopt;
        parts.push_back(part);
    }
    if (parts.empty()) return std::nullopt;
    std::string key = parts.front();
    for (std::size_t i = 1; i < parts.size(); ++i) key += "/" + parts[i];
    return key;
}

struct SplitPath {
    std::string directory;
    std::string stem;
    std::string extension;
};

SplitPath splitPath(const std::string& path) {
    const std::size_t slash = path.rfind('/');
    const std::string directory = slash == std::string::npos ? std::string() : path.substr(0, slash);
    const std::string fileName = slash == std::string::npos ? path : path.substr(slash + 1);
    const std::size_t dot = fileName.rfind('.');
    if (dot != std::string::npos && dot > 0) return {directory, fileName.substr(0, dot), fileName.substr(dot + 1)};
    return {directory, fileName, ""};
}

std::string parentDirOf(const std::string& path) {
    const std::size_t slash = path.rfind('/');
    return slash == std::string::npos ? std::string() : path.substr(0, slash);
}

std::set<std::string> declaredNested(sqlite3* db, const std::string& userId, const fs::path& root) {
    std::set<std::string> out;
    for (const std::string& path : store::workspaceFolders(db, userId)) {
        std::error_code ec;
        const fs::path real = fs::canonical(wire::pathFromUtf8(path), ec);
        if (ec) continue;
        const fs::path relative = real.lexically_relative(root);
        if (relative.empty() || relative == "." || *relative.begin() == "..") continue;
        out.insert(lower(wire::pathUtf8(relative.generic_string())));
    }
    return out;
}

bool isNestedDir(const fs::path& root, const std::set<std::string>& declared, const std::string& key) {
    if (key.empty() || !workspaceKey(key)) return false;
    if (declared.contains(lower(key))) return true;
    const auto under = pathUnder(root, key);
    std::error_code ec;
    return under && fs::is_directory(fs::symlink_status(*under, ec)) && fs::exists(fs::symlink_status(*under / ".nodetool", ec));
}

bool holdsNested(const fs::path& root, const std::set<std::string>& declared, const std::string& key) {
    for (std::size_t slash = key.find('/'); slash != std::string::npos && slash > 0; slash = key.find('/', slash + 1)) {
        if (isNestedDir(root, declared, key.substr(0, slash))) return true;
    }
    return false;
}

bool coversNested(const fs::path& root, const std::set<std::string>& declared, const std::string& key) {
    return holdsNested(root, declared, key) || isNestedDir(root, declared, key);
}

std::optional<std::uint64_t> parseNonNegativeUint64(const Ordered& value) {
    if (value.is_number_unsigned()) return value.get<std::uint64_t>();
    if (value.is_number_integer()) {
        const std::int64_t v = value.get<std::int64_t>();
        return v >= 0 ? std::optional<std::uint64_t>(static_cast<std::uint64_t>(v)) : std::nullopt;
    }
    if (value.is_number_float()) {
        const double v = value.get<double>();
        // 2^64 is exactly representable as IEEE 754 double (18446744073709551616.0).
        // Any finite integral double in [0, 2^64) converts to uint64_t without UB.
        constexpr double kTwoPow64 = 18446744073709551616.0;
        if (!std::isfinite(v) || v < 0.0 || v >= kTwoPow64 || std::trunc(v) != v) return std::nullopt;
        return static_cast<std::uint64_t>(v);
    }
    return std::nullopt;
}

std::optional<std::int64_t> parseNonNegativeInt64(const Ordered& value) {
    const auto u = parseNonNegativeUint64(value);
    if (!u || *u > static_cast<std::uint64_t>(std::numeric_limits<std::int64_t>::max())) return std::nullopt;
    return static_cast<std::int64_t>(*u);
}

Ordered stripServerOwnedKeys(const Ordered& metadata) {
    return stripAllServerOwnedKeys(metadata);
}

bool isCaseInsensitiveRoot(const fs::path& root) noexcept {
#if defined(_WIN32)
    (void)root;
    return true;
#elif defined(__APPLE__) && defined(_PC_CASE_SENSITIVE)
    // CARBON-ASSET-CPP-6: query actual APFS/HFS+ volume case sensitivity rather than hardcoding true.
    const long cs = ::pathconf(root.c_str(), _PC_CASE_SENSITIVE);
    if (cs == 0) return true;
    if (cs == 1) return false;
    return false;
#else
    return gapfiles::isLinuxCasefoldDir(root);
#endif
}

bool isSameProjectPathAlias(const fs::path& root, std::string_view a, std::string_view b) {
    if (a == b) return true;
    if (unicode::normalizeNfc(a) == unicode::normalizeNfc(b)) return true;
    if (isCaseInsensitiveRoot(root)) {
        return gapfiles::foldPathCaseInsensitive(a) == gapfiles::foldPathCaseInsensitive(b);
    }
    return false;
}

bool hasDocumentMutationsTable(sqlite3* db) {
    Statement q(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'document_mutations'");
    return q.row();
}

bool recordAssetOpCommit(sqlite3* db, const std::string& userId, const std::string& opId,
                         const std::string& assetId, const std::string& projectId,
                         const std::string& target, const std::string& updatedAt) {
    if (!hasDocumentMutationsTable(db)) return true;
    const std::string payload = Json{{"assetId", assetId}, {"projectId", projectId}, {"target", target}}.dump();
    Statement ins(db,
                  "INSERT OR REPLACE INTO document_mutations "
                  "(id, kind, document_id, mutation_id, result_updated_at, schema_version, stripped_json, left_file_json, created_at) "
                  "VALUES (?, ?, ?, ?, ?, 1, '[]', ?, ?)");
    return ins.text(transport::randomHex32())
        .text(std::string(kAssetOpCommitKind))
        .text(userId)
        .text(opId)
        .text(updatedAt)
        .text(payload)
        .text(updatedAt)
        .done();
}

gapnames::CommitCheck checkAssetOpCommit(sqlite3* db, const std::string& userId, const std::string& opId) {
    if (!hasDocumentMutationsTable(db)) return gapnames::CommitCheck::NotCommitted;
    Statement q(db, "SELECT 1 FROM document_mutations WHERE kind = ? AND document_id = ? AND mutation_id = ? LIMIT 1");
    const int rc = q.text(std::string(kAssetOpCommitKind)).text(userId).text(opId).step();
    if (rc == SQLITE_ROW) return gapnames::CommitCheck::Committed;
    if (rc == SQLITE_DONE) return gapnames::CommitCheck::NotCommitted;
    return gapnames::CommitCheck::Error;
}

void deleteAssetOpCommit(sqlite3* db, const std::string& userId, const std::string& opId) {
    if (!hasDocumentMutationsTable(db)) return;
    Statement del(db, "DELETE FROM document_mutations WHERE kind = ? AND document_id = ? AND mutation_id = ?");
    (void)del.text(std::string(kAssetOpCommitKind)).text(userId).text(opId).done();
}

void pruneImportReceipts(sqlite3* db, const std::string& userId) {
    if (userId.empty() || !hasDocumentMutationsTable(db)) return;
    Statement prune(db,
                    "DELETE FROM document_mutations WHERE kind = ? AND document_id = ? AND id NOT IN ("
                    "SELECT id FROM document_mutations WHERE kind = ? AND document_id = ? "
                    "ORDER BY created_at DESC, id DESC LIMIT ?)");
    (void)prune.text(std::string(kImportReceiptKind))
        .text(userId)
        .text(std::string(kImportReceiptKind))
        .text(userId)
        .integer(kImportReceiptsKeptPerUser)
        .done();
}

bool recordImportReceipt(sqlite3* db, const std::string& userId, const std::string& handle,
                         const std::string& assetId, const std::string& projectId, const std::string& updatedAt) {
    if (!hasDocumentMutationsTable(db)) return true;
    const std::string payload = Json{{"assetId", assetId}, {"projectId", projectId}}.dump();
    Statement ins(db,
                  "INSERT OR REPLACE INTO document_mutations "
                  "(id, kind, document_id, mutation_id, result_updated_at, schema_version, stripped_json, left_file_json, created_at) "
                  "VALUES (?, ?, ?, ?, ?, 1, '[]', ?, ?)");
    const bool ok = ins.text(transport::randomHex32())
        .text(std::string(kImportReceiptKind))
        .text(userId)
        .text(handle)
        .text(updatedAt)
        .text(payload)
        .text(updatedAt)
        .done();
    // CARBON-ASSET-CPP-11: bound per-user import receipt retention atomically with each import.
    if (ok) pruneImportReceipts(db, userId);
    return ok;
}

struct ImportReceipt {
    std::string assetId;
    std::string projectId;
};

std::optional<ImportReceipt> findImportReceipt(sqlite3* db, const std::string& userId, const std::string& handle) {
    if (handle.empty() || !hasDocumentMutationsTable(db)) return std::nullopt;
    Statement q(db, "SELECT left_file_json FROM document_mutations WHERE kind = ? AND document_id = ? AND mutation_id = ? LIMIT 1");
    if (!q.text(std::string(kImportReceiptKind)).text(userId).text(handle).row()) {
        if (q.failed()) throw refuse(ErrorCode::Internal, std::string("failed to read import receipt: ") + sqlite3_errmsg(db));
        return std::nullopt;
    }
    const Json parsed = Json::parse(q.columnText(0), nullptr, false);
    if (!parsed.is_object()) return std::nullopt;
    const std::string assetId = stringOf(parsed, "assetId");
    const std::string projectId = stringOf(parsed, "projectId");
    if (assetId.empty()) return std::nullopt;
    return ImportReceipt{assetId, projectId};
}

std::vector<AssetRow> findExistingExactPathOwners(sqlite3* db, const std::string& userId,
                                                  const std::string& canonicalProjectId, const fs::path& root,
                                                  const std::string& targetKey,
                                                  const std::optional<FileFacts>& diskFacts) {
    std::vector<std::string> projVals;
    const std::string projClause = store::projectCondition("project_id", userId, canonicalProjectId, projVals);
    const std::string sql =
        "SELECT id, project_id, name, content_type, metadata, workspace_path, external_path, updated_at, "
        "parent_id, COALESCE(favorite, 0), timeline_id, sketch_document_id "
        "FROM nodetool_assets WHERE user_id = ? AND " +
        projClause + " AND workspace_path IS NOT NULL AND workspace_path != '' AND content_type != 'folder'";
    Statement q(db, sql.c_str());
    q.text(userId);
    for (const auto& v : projVals) q.text(v);
    std::vector<AssetRow> matches;
    while (q.row()) {
        AssetRow row = assetRowFromStatement(q);
        if (!row.workspacePath || row.workspacePath->empty()) continue;
        bool matched = isSameProjectPathAlias(root, *row.workspacePath, targetKey);
        if (!matched && diskFacts && diskFacts->regular) {
            if (const auto otherPath = pathUnder(root, *row.workspacePath)) {
                if (const auto otherFacts = factsOf(*otherPath);
                    otherFacts && otherFacts->regular &&
                    otherFacts->device == diskFacts->device && otherFacts->inode == diskFacts->inode) {
                    matched = true;
                }
            }
        }
        if (matched) matches.push_back(std::move(row));
    }
    if (q.failed()) throw refuse(ErrorCode::Internal, std::string("failed to check path ownership: ") + sqlite3_errmsg(db));
    return matches;
}

bool projectHasPathOwner(sqlite3* db, const std::string& userId, const std::string& canonicalProjectId,
                         const fs::path& root, const std::string& targetKey,
                         const std::string& excludeAssetId = {}) {
    std::vector<std::string> projVals;
    const std::string projClause = store::projectCondition("project_id", userId, canonicalProjectId, projVals);
    const std::string sql =
        "SELECT id, workspace_path FROM nodetool_assets WHERE user_id = ? AND " + projClause +
        " AND workspace_path IS NOT NULL AND workspace_path != '' AND content_type != 'folder'";
    Statement q(db, sql.c_str());
    q.text(userId);
    for (const auto& v : projVals) q.text(v);
    while (q.row()) {
        const std::string rid = q.columnText(0);
        if (!excludeAssetId.empty() && rid == excludeAssetId) continue;
        if (isSameProjectPathAlias(root, q.columnText(1), targetKey)) return true;
    }
    if (q.failed()) return true; // Fail closed on DB error so recovery/claim never deletes an owned file.
    return false;
}

std::optional<fs::path> verifiedExternalPath(const std::string& externalPath, const Ordered& metadata) {
    if (externalPath.empty()) return std::nullopt;
    const fs::path given = wire::pathFromUtf8(externalPath);
    if (!given.is_absolute()) return std::nullopt;
    std::error_code ec;
    const fs::path real = fs::canonical(given, ec);
    if (ec) return std::nullopt;
    const auto facts = factsOf(real);
    if (!facts || !facts->regular) return std::nullopt;
    if (metadata.is_object()) {
        if (const auto it = metadata.find("external_size"); it != metadata.end() && it->is_number()) {
            const auto recorded = parseNonNegativeUint64(*it);
            if (!recorded || *recorded != facts->size) {
                return std::nullopt;
            }
        }
        if (const auto it = metadata.find("external_mtime"); it != metadata.end() && it->is_number()) {
            const double recorded = it->get<double>();
            if (!std::isfinite(recorded) || std::trunc(recorded) != std::trunc(facts->mtimeMs)) {
                return std::nullopt;
            }
        }
    }
    return real;
}

void deleteDerivedFiles(const fs::path& assetsDir, const std::string& userId, const std::string& id,
                        const std::string& contentType, bool withStoredBytes) {
    const std::array<std::string, 4> names{id + "_thumb.jpg", id + "_proxy.mp4", id + "_proxy.webm", id + "_proxy.json"};
    std::vector<fs::path> files;
    const auto plain = [](const std::string& part) {
        return !part.empty() && part.find_first_of(std::string("/\\\0", 3)) == std::string::npos && part != "." && part != "..";
    };
    for (const std::string& name : names) {
        if (!plain(name)) continue;
        if (plain(userId)) files.push_back(assetsDir / wire::pathFromUtf8(userId) / wire::pathFromUtf8(name));
        files.push_back(assetsDir / wire::pathFromUtf8(name));
    }
    if (withStoredBytes) {
        for (fs::path& file : legacyFiles(assetsDir, userId, id, contentType)) files.push_back(std::move(file));
    }
    for (const fs::path& file : files) {
        if (fileInside(assetsDir, file)) gapfiles::removeFile(file);
    }
}

} // namespace

// The helpers above, for asset_manage.cpp (gap_names.h).
namespace gapnames {
std::string lower(std::string text) { return server::lower(std::move(text)); }
std::string normalizeTag(std::string_view raw) { return unicode::toLowerUnicode(unicode::trimUnicode(raw)); }
std::string isoOf(std::int64_t ms) { return server::isoOf(ms); }
std::string normalizeContentType(const std::string& contentType, const std::string& fileName) {
    return server::normalizeContentType(contentType, fileName);
}
std::string fileExtension(const std::string& contentType) { return server::fileExtension(contentType); }
std::string fileStem(const std::string& name, const std::string& contentType) { return server::fileStem(name, contentType); }
bool isSystemEntityMetadata(const Ordered& metadata) { return server::isSystemEntityMetadata(metadata); }
std::optional<std::string> workspaceKey(const std::string& path) { return server::workspaceKey(path); }
std::optional<std::uint64_t> parseNonNegativeUint64(const Ordered& value) {
    return server::parseNonNegativeUint64(value);
}
std::optional<std::int64_t> parseNonNegativeInt64(const Ordered& value) {
    return server::parseNonNegativeInt64(value);
}
std::optional<Hashes> hashesOf(const fs::path& path, std::uint64_t size) {
    auto hashes = server::hashesOf(path, size);
    if (!hashes) return std::nullopt;
    return Hashes{std::move(hashes->full), std::move(hashes->partial)};
}
std::optional<Hashes> hashesOfEntry(const gapfiles::PinnedDir& dir, std::string_view name, gapfiles::FileFacts* outFacts) {
    auto hashes = server::hashesOfEntry(dir, name, outFacts);
    if (!hashes) return std::nullopt;
    return Hashes{std::move(hashes->full), std::move(hashes->partial)};
}
Ordered keepOwned(const Ordered& next, const Ordered& current, bool withCopyKeys) { return server::keepOwned(next, current, withCopyKeys); }
Ordered stripServerOwnedKeys(const Ordered& metadata) { return server::stripServerOwnedKeys(metadata); }
Ordered withFingerprint(const Ordered& metadata, const FileFacts& facts, const std::string& partialHash) {
    return server::withFingerprint(metadata, facts, partialHash);
}
bool isSameProjectPathAlias(const fs::path& root, std::string_view a, std::string_view b) {
    return server::isSameProjectPathAlias(root, a, b);
}
bool hasDocumentMutationsTable(sqlite3* db) { return server::hasDocumentMutationsTable(db); }
bool recordAssetOpCommit(sqlite3* db, const std::string& userId, const std::string& opId,
                         const std::string& assetId, const std::string& projectId,
                         const std::string& target, const std::string& updatedAt) {
    return server::recordAssetOpCommit(db, userId, opId, assetId, projectId, target, updatedAt);
}
CommitCheck checkAssetOpCommit(sqlite3* db, const std::string& userId, const std::string& opId) {
    return server::checkAssetOpCommit(db, userId, opId);
}
void deleteAssetOpCommit(sqlite3* db, const std::string& userId, const std::string& opId) {
    server::deleteAssetOpCommit(db, userId, opId);
}
wire::ChangeEvent eventOf(std::string kind, std::string id, std::string projectId, wire::Change change, const std::string& updatedAt,
                          const std::string& ownerId) {
    return server::eventOf(std::move(kind), std::move(id), std::move(projectId), change, updatedAt, ownerId);
}
std::optional<fs::path> pathUnder(const fs::path& folder, const std::string& stored) { return server::pathUnder(folder, stored); }
std::optional<fs::path> fileInside(const fs::path& folder, const fs::path& path) { return server::fileInside(folder, path); }
std::optional<fs::path> verifiedExternalPath(const std::string& externalPath, const Ordered& metadata) {
    return server::verifiedExternalPath(externalPath, metadata);
}
std::vector<fs::path> legacyFiles(const fs::path& assets, const std::string& userId, const std::string& id, const std::string& contentType) {
    return server::legacyFiles(assets, userId, id, contentType);
}
void deleteDerivedFiles(const fs::path& assetsDir, const std::string& userId, const std::string& id,
                        const std::string& contentType, bool withStoredBytes) {
    server::deleteDerivedFiles(assetsDir, userId, id, contentType, withStoredBytes);
}

bool FolderLockSet::acquire(const fs::path& database, const std::set<std::pair<std::string, std::string>>& targets) {
    if (database.empty() || targets.empty()) return true;
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::seconds(30);
    for (const auto& [userId, projectId] : targets) {
        auto lock = std::make_unique<savefiles::FolderLock>(database, userId, projectId, deadline);
        if (!lock->held()) {
            while (!m_locks.empty()) m_locks.pop_back();
            return false;
        }
        m_locks.push_back(std::move(lock));
    }
    return true;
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
    std::string replaceAssetId;  // non-empty when staged specifically to replace this asset
    fs::path folder;
    std::string target;  // workspace path of the import, relative to `folder`
    bool exactPath = false;
    std::string name;
    std::string contentType;
    fs::path staging;
    fs::path journal;
};

Json journalOf(const Handle& handle, const std::string& instanceId, std::string_view state) {
    return {{"handle", handle.handle}, {"assetId", handle.handle}, {"userId", handle.userId}, {"projectId", handle.projectId},
            {"folder", wire::pathUtf8(handle.folder)}, {"target", handle.target}, {"exactPath", handle.exactPath},
            {"staging", wire::pathUtf8(handle.staging)}, {"state", state}, {"daemon", instanceId}};
}

// CARBON-ASSET-CPP-4: unlink handle staging files strictly through PinnedDir no-follow handles
// so symlinked .nodetool/staging ancestors can never redirect deletion outside the project root.
void dropHandleFiles(const fs::path& folder, const std::string& handleId) {
    if (folder.empty() || handleId.empty()) return;
    const auto rootDir = gapfiles::PinnedDir::openNoFollow(folder);
    const auto stagingDir = rootDir ? rootDir->openRelativeDir(wire::pathFromUtf8(kStagingDir)) : std::nullopt;
    if (!stagingDir) return;
    (void)stagingDir->unlinkEntry(handleId + ".part");
    (void)stagingDir->unlinkEntry(handleId + ".json");
}

bool isHex32(std::string_view s) noexcept {
    if (s.size() != 32U) return false;
    return std::all_of(s.begin(), s.end(), [](unsigned char c) { return (c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'); });
}

bool isDaemonOwnedStagingOrphan(std::string_view name) {
    // <32-hex>.part or <32-hex>.bak
    if (name.size() == 37U && isHex32(name.substr(0, 32U)) && name.ends_with(".part")) return true;
    if (name.size() == 36U && isHex32(name.substr(0, 32U)) && name.ends_with(".bak")) return true;
    // CARBON-ASSET-CPP-10: collect-<32-hex>.part created by Write::collectLinked.
    if (name.size() == 45U && name.starts_with("collect-") && isHex32(name.substr(8U, 32U)) &&
        name.ends_with(".part")) {
        return true;
    }
    // CARBON-ASSET-CPP-10: daemon temp files: .<leaf>.<32-hex>.tmp (POSIX PinnedDir) and
    // <leaf>.<32-hex>.tmp (Windows/writeFileDurable, including .json/.part/.bak temps).
    if (name.size() > 37U && name.ends_with(".tmp")) {
        const std::size_t suffixStart = name.size() - 37U;
        if (name[suffixStart] == '.' && isHex32(name.substr(suffixStart + 1U, 32U))) {
            if (suffixStart > 1U || (suffixStart == 1U && name[0] != '.')) return true;
        }
    }
    return false;
}

std::optional<std::string> recordedHashInMeta(const Ordered& meta) {
    if (!meta.is_object()) return std::nullopt;
    const auto it = meta.find("workspace_hash");
    if (it == meta.end() || !it->is_string()) return std::nullopt;
    const std::string val = it->get<std::string>();
    return val.empty() ? std::nullopt : std::optional<std::string>(val);
}

// The recovery of 4.8, for every entry an earlier daemon run left in the
// staging folder of a workspace row.
// FS-11 / CPP-2: opens folder/.nodetool/staging via pinned no-follow directory handles.
// CPP-12: acquires cross-process FolderLockSet before touching any folder.
// CPP-11: verifies exact commit markers / row identity before unlinking old targets.
// CPP-16: recovers interrupted cross-project copy and move journals.
void recover(sqlite3* db, const fs::path& database) {
    bool anyFolderSkipped = false;
    bool wsHasProjectId = false;
    {
        Statement pragma(db, "PRAGMA table_info(nodetool_workspaces)");
        while (pragma.row()) {
            if (pragma.columnText(1) == "project_id") wsHasProjectId = true;
        }
        if (pragma.failed()) anyFolderSkipped = true;
    }
    struct WorkspaceTarget {
        fs::path folder;
        std::set<std::pair<std::string, std::string>> lockTargets;
    };
    std::map<std::string, WorkspaceTarget> targetsByKey;
    {
        const char* sql = wsHasProjectId
            ? "SELECT w.path, COALESCE(w.user_id, ''), COALESCE(NULLIF(w.project_id, ''), p.id, ''), COALESCE(p.kind, '') "
              "FROM nodetool_workspaces w "
              "LEFT JOIN projects p ON p.workspace_id = w.id AND p.user_id = w.user_id AND p.deleted_at IS NULL "
              "WHERE w.path IS NOT NULL AND w.path != ''"
            : "SELECT w.path, COALESCE(w.user_id, ''), COALESCE(p.id, ''), COALESCE(p.kind, '') "
              "FROM nodetool_workspaces w "
              "LEFT JOIN projects p ON p.workspace_id = w.id AND p.user_id = w.user_id AND p.deleted_at IS NULL "
              "WHERE w.path IS NOT NULL AND w.path != ''";
        Statement query(db, sql);
        while (query.row()) {
            const fs::path folder = wire::pathFromUtf8(query.columnText(0));
            if (!folder.is_absolute()) continue;
            const std::string userId = query.columnText(1);
            std::string projId = query.columnText(2);
            const std::string kind = query.columnText(3);
            if (projId.empty() && kind == "personal" && !userId.empty()) projId = "personal:" + userId;
            std::error_code ec;
            const fs::path canon = fs::canonical(folder, ec);
            const fs::path effective = ec ? folder : canon;
            const std::string mapKey = wire::pathUtf8(effective);
            auto& target = targetsByKey[mapKey];
            target.folder = effective;
            if (!userId.empty() && !projId.empty()) target.lockTargets.emplace(userId, projId);
        }
        if (query.failed()) anyFolderSkipped = true;
    }

    const auto isSafeBackupName = [](std::string_view name) noexcept {
        return name.size() > 4 && name.ends_with(".bak") &&
               name.find('/') == std::string_view::npos &&
               name.find('\\') == std::string_view::npos &&
               name.find('\0') == std::string_view::npos &&
               name != "." && name != "..";
    };
    const auto isSafePartName = [](std::string_view name) noexcept {
        return name.size() > 5 && name.ends_with(".part") &&
               name.find('/') == std::string_view::npos &&
               name.find('\\') == std::string_view::npos &&
               name.find('\0') == std::string_view::npos &&
               name != "." && name != "..";
    };
    const auto uintFrom = [](const Json& obj, const char* key) -> std::optional<std::uint64_t> {
        if (!obj.is_object()) return std::nullopt;
        const auto it = obj.find(key);
        if (it == obj.end()) return std::nullopt;
        if (it->is_number_unsigned()) return it->get<std::uint64_t>();
        if (it->is_number_integer() && it->get<std::int64_t>() >= 0) {
            return static_cast<std::uint64_t>(it->get<std::int64_t>());
        }
        return std::nullopt;
    };
    const auto doubleFrom = [](const Json& obj, const char* key) -> std::optional<double> {
        if (!obj.is_object()) return std::nullopt;
        const auto it = obj.find(key);
        return it != obj.end() && it->is_number() ? std::optional(it->get<double>()) : std::nullopt;
    };

    struct DeferredMoveJournal {
        fs::path destFolder;
        std::string journalName;
        Json entry;
    };
    std::vector<DeferredMoveJournal> deferredMoves;
    std::set<std::string> retainedOpIds;

    for (const auto& [_, target] : targetsByKey) {
        const fs::path& folder = target.folder;
        gapnames::FolderLockSet folderLocks;
        if (!target.lockTargets.empty() && !folderLocks.acquire(database, target.lockTargets)) {
            // Another process holds the project folder lock; never race with an active writer.
            anyFolderSkipped = true;
            continue;
        }
        // CARBON-ASSET-R3-CPP-1: mark anyFolderSkipped on every Pass 1 failure that can leave an
        // unmounted or unreadable workspace's staging journals uninspected, so __asset_op_commit__
        // rows are never pruned before the folder returns.
        const auto rootDir = gapfiles::PinnedDir::openNoFollow(folder);
        if (!rootDir) {
            anyFolderSkipped = true;
            continue;
        }
        const auto nodetoolDir = rootDir->openChildDir(".nodetool");
        if (!nodetoolDir) {
            if (rootDir->statEntry(".nodetool").status != gapfiles::FileFactsStatus::NotFound) {
                anyFolderSkipped = true;
            }
            continue;
        }
        const auto stagingDir = nodetoolDir->openChildDir("staging");
        if (!stagingDir) {
            if (nodetoolDir->statEntry("staging").status != gapfiles::FileFactsStatus::NotFound) {
                anyFolderSkipped = true;
            }
            continue;
        }
        const auto entryNames = stagingDir->listEntryNames();
        if (!entryNames) {
            anyFolderSkipped = true;
            continue;
        }

        std::set<std::string> retainedNames;
        for (const std::string& name : *entryNames) {
            if (name.size() <= 5 || !name.ends_with(".json")) continue;
            const auto content = stagingDir->readRegularFile(name);
            if (!content) {
                const auto st = stagingDir->statEntry(name);
                if (st.status == gapfiles::FileFactsStatus::Error ||
                    (st.status == gapfiles::FileFactsStatus::Ok && st.facts.regular)) {
                    anyFolderSkipped = true;
                    retainedNames.insert(name);
                    retainedNames.insert(name.substr(0, name.size() - 5) + ".part");
                    continue;
                }
            }
            const Json entry = content ? Json::parse(*content, nullptr, false) : Json();
            const std::string stem = name.substr(0, name.size() - 5);
            const std::string partName = stem + ".part";
            const std::string state = stringOf(entry, "state");
            const std::string assetId = stringOf(entry, "assetId");
            const std::string targetStr = stringOf(entry, "target");

            // Cross-project moves need locks on BOTH source and destination in sorted order;
            // defer until after this single-folder lock is released to preserve strict lock ordering.
            if (state == "moving_project" || state == "moved_project_staged") {
                retainedNames.insert(name);
                if (const std::string sp = stringOf(entry, "stagingPart"); isSafePartName(sp)) {
                    retainedNames.insert(sp);
                } else {
                    retainedNames.insert(partName);
                }
                deferredMoves.push_back({folder, name, entry});
                continue;
            }

            if (state == "copy_project") {
                const std::string opId = stringOf(entry, "opId");
                const std::string userId = stringOf(entry, "userId");
                const std::string destProjectId = stringOf(entry, "destProjectId");
                const bool hasCommitMarker = entry.is_object() && entry.value("hasCommitMarker", false);
                bool committed = false;
                bool keepJournal = false;
                if (hasCommitMarker && !opId.empty() && !userId.empty() && hasDocumentMutationsTable(db)) {
                    const auto chk = checkAssetOpCommit(db, userId, opId);
                    if (chk == gapnames::CommitCheck::Error) keepJournal = true;
                    else committed = (chk == gapnames::CommitCheck::Committed);
                } else if (entry.is_object() && entry.contains("entries") && entry["entries"].is_array() && !entry["entries"].empty()) {
                    bool allPresent = true;
                    for (const auto& item : entry["entries"]) {
                        const std::string eid = stringOf(item, "assetId");
                        const std::string etarget = stringOf(item, "target");
                        if (eid.empty() || etarget.empty()) {
                            keepJournal = true;
                            break;
                        }
                        Statement q(db, "SELECT workspace_path FROM nodetool_assets WHERE id = ? AND user_id = ? LIMIT 1");
                        const int rc = q.text(eid).text(userId).step();
                        if (rc == SQLITE_ROW) {
                            if (q.columnText(0) != etarget) allPresent = false;
                        } else if (rc == SQLITE_DONE) {
                            allPresent = false;
                        } else {
                            keepJournal = true;
                            break;
                        }
                    }
                    if (!keepJournal) committed = allPresent;
                } else {
                    keepJournal = true;
                }

                if (!keepJournal && !committed && entry.is_object() && entry.contains("entries") && entry["entries"].is_array()) {
                    for (const auto& item : entry["entries"]) {
                        const std::string etarget = stringOf(item, "target");
                        if (etarget.empty()) continue;
                        if (!userId.empty() && !destProjectId.empty() &&
                            projectHasPathOwner(db, userId, destProjectId, folder, etarget)) {
                            continue;
                        }
                        const auto relParent = parentDirOf(etarget);
                        const std::string leaf = wire::pathUtf8(wire::pathFromUtf8(etarget).filename());
                        const auto pDir = rootDir->openRelativeDir(relParent.empty() ? fs::path() : wire::pathFromUtf8(relParent));
                        if (!pDir) continue;
                        const auto dev = uintFrom(item, "device");
                        const auto ino = uintFrom(item, "inode");
                        const std::string sha = stringOf(item, "sha256");
                        if (dev && ino && !sha.empty()) {
                            const auto disposed = pDir->unlinkIfIdentityMatches(leaf, *dev, *ino, sha);
                            if (disposed == gapfiles::DisposeResult::Busy || disposed == gapfiles::DisposeResult::Failed) {
                                keepJournal = true;
                            }
                        } else if (!sha.empty()) {
                            // CARBON-ASSET-CPP-2: cross-device copy fallback recorded sha256 without (device, inode);
                            // verify exact content hash before unlinking so uncommitted files are never orphaned.
                            const auto st = pDir->statEntry(leaf);
                            if (st.status == gapfiles::FileFactsStatus::Ok && st.facts.regular) {
                                FileFacts curFacts{};
                                const auto curH = hashesOfEntry(*pDir, leaf, &curFacts);
                                if (!curH) {
                                    keepJournal = true;
                                } else if (curH->full == sha) {
                                    const auto disposed = pDir->unlinkIfIdentityMatches(leaf, curFacts.device, curFacts.inode, sha);
                                    if (disposed == gapfiles::DisposeResult::Busy || disposed == gapfiles::DisposeResult::Failed) {
                                        keepJournal = true;
                                    }
                                }
                            } else if (st.status == gapfiles::FileFactsStatus::Error) {
                                keepJournal = true;
                            }
                        } else {
                            const auto st = pDir->statEntry(leaf);
                            if (st.status == gapfiles::FileFactsStatus::Ok && st.facts.regular && st.facts.size == 0) {
                                if (!pDir->unlinkEntry(leaf)) keepJournal = true;
                                else (void)pDir->sync();
                            }
                        }
                    }
                }
                if (keepJournal) {
                    retainedNames.insert(name);
                    if (!opId.empty()) retainedOpIds.insert(opId);
                    if (entry.is_object() && entry.contains("entries") && entry["entries"].is_array()) {
                        for (const auto& item : entry["entries"]) {
                            if (const std::string sp = stringOf(item, "stagingPart"); isSafePartName(sp)) {
                                retainedNames.insert(sp);
                            }
                        }
                    }
                } else {
                    if (entry.is_object() && entry.contains("entries") && entry["entries"].is_array()) {
                        for (const auto& item : entry["entries"]) {
                            if (const std::string sp = stringOf(item, "stagingPart"); isSafePartName(sp)) {
                                (void)stagingDir->unlinkEntry(sp);
                            }
                        }
                    }
                    if (committed && !opId.empty() && !userId.empty()) deleteAssetOpCommit(db, userId, opId);
                    (void)stagingDir->unlinkEntry(name);
                }
                continue;
            }

            if (state == "replacing" || state == "replaced") {
                const std::string backupName = stringOf(entry, "backup");
                const std::string nextUpdatedAt = stringOf(entry, "nextUpdatedAt");
                const std::string userId = stringOf(entry, "userId");
                const std::string projectId = stringOf(entry, "projectId");
                const std::string opId = stringOf(entry, "opId");
                const std::string oldTargetStr = stringOf(entry, "oldTarget");
                const std::string oldSha256 = stringOf(entry, "oldSha256");
                const std::string newPartialHash = stringOf(entry, "newPartialHash");
                const bool hasCommitMarker = entry.is_object() && entry.value("hasCommitMarker", false);
                const bool isMovingReplace = !oldTargetStr.empty() && oldTargetStr != targetStr;
                bool committed = false;
                bool keepJournal = false;
                std::string resolvedOwner = userId;
                std::string resolvedProject = projectId;

                if (hasCommitMarker && !opId.empty() && !userId.empty() && hasDocumentMutationsTable(db)) {
                    const auto chk = checkAssetOpCommit(db, userId, opId);
                    if (chk == gapnames::CommitCheck::Error) keepJournal = true;
                    else committed = (chk == gapnames::CommitCheck::Committed);
                } else if (!assetId.empty() && !nextUpdatedAt.empty()) {
                    Statement query(db, "SELECT user_id, project_id, workspace_path, updated_at, metadata FROM nodetool_assets WHERE id = ?");
                    const int rc = query.text(assetId).step();
                    if (rc == SQLITE_ROW) {
                        const std::string rowUser = query.columnText(0);
                        const std::string rowProj = query.columnText(1);
                        const std::string rowWs = query.columnText(2);
                        const std::string curUpdatedAt = query.columnText(3);
                        const Ordered rowMeta = metadataOf(query.column(4));
                        if (resolvedOwner.empty()) resolvedOwner = rowUser;
                        if (resolvedProject.empty()) resolvedProject = rowProj;

                        const bool ownerOk = userId.empty() || rowUser == userId;
                        const bool projectOk = projectId.empty() || rowProj == projectId ||
                                               store::answeredProject(rowUser, rowProj) == store::answeredProject(rowUser, projectId);
                        if (!ownerOk || !projectOk) {
                            keepJournal = true;
                        } else {
                            const std::int64_t curMs = msOfIso(curUpdatedAt);
                            const std::int64_t nextMs = msOfIso(nextUpdatedAt);
                            const bool exactTime = (curUpdatedAt == nextUpdatedAt);
                            const bool laterTime = (curMs >= 0 && nextMs >= 0 && curMs > nextMs);
                            if (isMovingReplace) {
                                // An extension-changing move only committed if the row actually points at targetStr.
                                committed = (rowWs == targetStr) && (exactTime || laterTime);
                            } else if (rowWs == targetStr && exactTime) {
                                committed = true;
                            } else if (rowWs == targetStr && laterTime) {
                                const auto recHash = recordedHashInMeta(rowMeta);
                                if (!newPartialHash.empty() && recHash) {
                                    committed = (*recHash == newPartialHash);
                                } else {
                                    // Unrelated later update without commit marker or hash proof: retain journal.
                                    keepJournal = true;
                                }
                            } else {
                                committed = false;
                            }
                        }
                    } else if (rc != SQLITE_DONE) {
                        keepJournal = true;
                    }
                } else {
                    keepJournal = true;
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
                                const auto device = uintFrom(entry, "device");
                                const auto inode = uintFrom(entry, "inode");
                                const bool hasIdentity = device.has_value() && inode.has_value();
                                const bool identityMatch = hasIdentity && *device == facts->device && *inode == facts->inode;
                                const bool hashMatch = !newSha256.empty() && hashes->full == newSha256;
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
                                        const std::string relParent = parentDirOf(targetStr);
                                        const std::string leaf = wire::pathUtf8(wire::pathFromUtf8(targetStr).filename());
                                        const auto pDir = rootDir->openRelativeDir(relParent.empty() ? fs::path() : wire::pathFromUtf8(relParent));
                                        if (!pDir || pDir->unlinkIfIdentityMatches(leaf, facts->device, facts->inode, newSha256) !=
                                                         gapfiles::DisposeResult::Clean) {
                                            keepJournal = true;
                                        }
                                    }
                                } else {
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
                if (!keepJournal && committed && isMovingReplace) {
                    // Require non-empty oldSha256 and confirm no current row owns oldTargetStr before unlinking.
                    if (oldSha256.empty()) {
                        keepJournal = true;
                    } else if (!resolvedOwner.empty() && !resolvedProject.empty() &&
                               projectHasPathOwner(db, resolvedOwner, resolvedProject, folder, oldTargetStr)) {
                        // A current row owns oldTargetStr: never delete it.
                    } else {
                        const std::string relParent = parentDirOf(oldTargetStr);
                        const std::string leaf = wire::pathUtf8(wire::pathFromUtf8(oldTargetStr).filename());
                        const auto pDir = rootDir->openRelativeDir(relParent.empty() ? fs::path() : wire::pathFromUtf8(relParent));
                        if (pDir) {
                            const auto oldDev = uintFrom(entry, "oldDevice");
                            const auto oldIno = uintFrom(entry, "oldInode");
                            gapfiles::DisposeResult disposed = gapfiles::DisposeResult::Clean;
                            if (oldDev && oldIno) {
                                disposed = pDir->unlinkIfIdentityMatches(leaf, *oldDev, *oldIno, oldSha256);
                            } else {
                                FileFacts oldFacts{};
                                if (const auto oldH = hashesOfEntry(*pDir, leaf, &oldFacts)) {
                                    if (oldH->full == oldSha256) {
                                        disposed = pDir->unlinkIfIdentityMatches(leaf, oldFacts.device, oldFacts.inode, oldSha256);
                                    } else {
                                        disposed = gapfiles::DisposeResult::Divergent;
                                    }
                                }
                            }
                            if (disposed == gapfiles::DisposeResult::Busy || disposed == gapfiles::DisposeResult::Failed) {
                                keepJournal = true;
                            }
                        }
                    }
                }
                if (keepJournal) {
                    retainedNames.insert(name);
                    retainedNames.insert(partName);
                    if (isSafeBackupName(backupName)) retainedNames.insert(backupName);
                    if (!opId.empty()) retainedOpIds.insert(opId);
                } else {
                    if (committed && !opId.empty() && !userId.empty()) deleteAssetOpCommit(db, userId, opId);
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
                const auto stored = pathUnder(folder, targetStr);
                const auto targetPath = stored ? fileInside(folder, *stored) : std::nullopt;
                if (targetPath) {
                    const auto facts = factsOf(*targetPath);
                    bool ours = false;
                    if (facts && facts->regular && entry.is_object()) {
                        if (state == "copied") {
                            const auto hashes = hashesOf(*targetPath, facts->size);
                            const auto size = uintFrom(entry, "size");
                            const auto mtimeMs = doubleFrom(entry, "mtimeMs");
                            ours = size && *size == facts->size && mtimeMs && *mtimeMs == facts->mtimeMs &&
                                   hashes && hashes->full == stringOf(entry, "sha256");
                        } else if (state == "copying" && !entry.contains("inode")) {
                            ours = facts->size == 0;
                        } else {
                            const auto device = uintFrom(entry, "device");
                            const auto inode = uintFrom(entry, "inode");
                            ours = device && *device == facts->device && inode && *inode == facts->inode;
                        }
                    }
                    if (ours) (void)rootDir->unlinkRelativeNoFollow(wire::pathFromUtf8(targetStr));
                }
            }
            (void)stagingDir->unlinkEntry(partName);
            (void)stagingDir->unlinkEntry(name);
        }
        // Only sweep unrecognized inactive daemon-owned temp/staging/backup files.
        for (const std::string& name : *entryNames) {
            if (retainedNames.contains(name)) continue;
            if (isDaemonOwnedStagingOrphan(name)) {
                (void)stagingDir->unlinkEntry(name);
            }
        }
    }

    // Pass 2: recover cross-project move journals under deterministic sorted (userId, projectId) lock sets.
    for (const auto& move : deferredMoves) {
        const Json& entry = move.entry;
        const std::string opId = stringOf(entry, "opId");
        const std::string userId = stringOf(entry, "userId");
        const std::string assetId = stringOf(entry, "assetId");
        const std::string srcProjectId = stringOf(entry, "srcProjectId");
        const std::string destProjectId = stringOf(entry, "destProjectId");
        const fs::path srcFolder = wire::pathFromUtf8(stringOf(entry, "srcFolder"));
        const std::string oldTarget = stringOf(entry, "oldTarget");
        const std::string oldSha256 = stringOf(entry, "oldSha256");
        const std::string targetStr = stringOf(entry, "target");
        const std::string newSha256 = stringOf(entry, "sha256");
        const bool hasCommitMarker = entry.is_object() && entry.value("hasCommitMarker", false);

        std::set<std::pair<std::string, std::string>> lockTargets;
        if (!userId.empty() && !srcProjectId.empty()) lockTargets.emplace(userId, srcProjectId);
        if (!userId.empty() && !destProjectId.empty()) lockTargets.emplace(userId, destProjectId);
        gapnames::FolderLockSet moveLocks;
        if (!lockTargets.empty() && !moveLocks.acquire(database, lockTargets)) {
            anyFolderSkipped = true;
            continue;
        }

        const auto destRoot = gapfiles::PinnedDir::openNoFollow(move.destFolder);
        const auto destStaging = destRoot ? destRoot->openRelativeDir(wire::pathFromUtf8(kStagingDir)) : std::nullopt;
        if (!destRoot || !destStaging) {
            anyFolderSkipped = true;
            continue;
        }

        bool committed = false;
        bool keepJournal = false;
        if (hasCommitMarker && !opId.empty() && !userId.empty() && hasDocumentMutationsTable(db)) {
            const auto chk = checkAssetOpCommit(db, userId, opId);
            if (chk == gapnames::CommitCheck::Error) keepJournal = true;
            else committed = (chk == gapnames::CommitCheck::Committed);
        } else if (!assetId.empty() && !userId.empty() && !destProjectId.empty() && !targetStr.empty()) {
            Statement q(db, "SELECT project_id, workspace_path FROM nodetool_assets WHERE id = ? AND user_id = ? LIMIT 1");
            const int rc = q.text(assetId).text(userId).step();
            if (rc == SQLITE_ROW) {
                committed = (q.columnText(0) == destProjectId && q.columnText(1) == targetStr);
            } else if (rc != SQLITE_DONE) {
                keepJournal = true;
            }
        } else {
            keepJournal = true;
        }

        if (!keepJournal && committed) {
            // Committed move: finish safely unlinking source file if it still matches identity + hash and is unowned.
            if (!oldTarget.empty() && !srcFolder.empty() && !oldSha256.empty()) {
                if (!projectHasPathOwner(db, userId, srcProjectId, srcFolder, oldTarget)) {
                    const auto srcRoot = gapfiles::PinnedDir::openNoFollow(srcFolder);
                    const std::string relParent = parentDirOf(oldTarget);
                    const std::string leaf = wire::pathUtf8(wire::pathFromUtf8(oldTarget).filename());
                    const auto srcParent =
                        srcRoot ? srcRoot->openRelativeDir(relParent.empty() ? fs::path() : wire::pathFromUtf8(relParent))
                                : std::nullopt;
                    const auto oldDev = uintFrom(entry, "oldDevice");
                    const auto oldIno = uintFrom(entry, "oldInode");
                    if (srcParent && oldDev && oldIno) {
                        const auto disposed = srcParent->unlinkIfIdentityMatches(leaf, *oldDev, *oldIno, oldSha256);
                        if (disposed == gapfiles::DisposeResult::Busy || disposed == gapfiles::DisposeResult::Failed) {
                            keepJournal = true;
                        }
                    }
                }
            }
        } else if (!keepJournal && !committed) {
            // Uncommitted move: remove destination copy if it matches identity + hash and is unowned.
            if (!targetStr.empty() && !projectHasPathOwner(db, userId, destProjectId, move.destFolder, targetStr)) {
                const std::string relParent = parentDirOf(targetStr);
                const std::string leaf = wire::pathUtf8(wire::pathFromUtf8(targetStr).filename());
                const auto dstParent = destRoot->openRelativeDir(relParent.empty() ? fs::path() : wire::pathFromUtf8(relParent));
                if (dstParent) {
                    const auto dev = uintFrom(entry, "device");
                    const auto ino = uintFrom(entry, "inode");
                    if (dev && ino && !newSha256.empty()) {
                        const auto disposed = dstParent->unlinkIfIdentityMatches(leaf, *dev, *ino, newSha256);
                        if (disposed == gapfiles::DisposeResult::Busy || disposed == gapfiles::DisposeResult::Failed) {
                            keepJournal = true;
                        }
                    } else if (!newSha256.empty()) {
                        // CARBON-ASSET-CPP-2: cross-device fallback recorded sha256 without (device, inode);
                        // verify exact content hash before unlinking so uncommitted files are never orphaned.
                        const auto st = dstParent->statEntry(leaf);
                        if (st.status == gapfiles::FileFactsStatus::Ok && st.facts.regular) {
                            FileFacts curFacts{};
                            const auto curH = hashesOfEntry(*dstParent, leaf, &curFacts);
                            if (!curH) {
                                keepJournal = true;
                            } else if (curH->full == newSha256) {
                                const auto disposed = dstParent->unlinkIfIdentityMatches(leaf, curFacts.device, curFacts.inode, newSha256);
                                if (disposed == gapfiles::DisposeResult::Busy || disposed == gapfiles::DisposeResult::Failed) {
                                    keepJournal = true;
                                }
                            }
                        } else if (st.status == gapfiles::FileFactsStatus::Error) {
                            keepJournal = true;
                        }
                    } else {
                        const auto st = dstParent->statEntry(leaf);
                        if (st.status == gapfiles::FileFactsStatus::Ok && st.facts.regular && st.facts.size == 0) {
                            if (!dstParent->unlinkEntry(leaf)) keepJournal = true;
                            else (void)dstParent->sync();
                        }
                    }
                }
            }
        }
        if (keepJournal) {
            if (!opId.empty()) retainedOpIds.insert(opId);
        } else {
            if (const std::string sp = stringOf(entry, "stagingPart"); isSafePartName(sp)) {
                (void)destStaging->unlinkEntry(sp);
            }
            if (committed && !opId.empty() && !userId.empty()) deleteAssetOpCommit(db, userId, opId);
            (void)destStaging->unlinkEntry(move.journalName);
        }
    }

    // CARBON-ASSET-CPP-11: bound __asset_import_receipt__ retention per user and prune
    // stale __asset_op_commit__ rows once recovery has confirmed no journal still references them.
    if (hasDocumentMutationsTable(db)) {
        std::vector<std::string> receiptUsers;
        {
            Statement q(db, "SELECT DISTINCT document_id FROM document_mutations WHERE kind = ?");
            q.text(std::string(kImportReceiptKind));
            while (q.row()) {
                const std::string uid = q.columnText(0);
                if (!uid.empty()) receiptUsers.push_back(uid);
            }
        }
        for (const std::string& uid : receiptUsers) {
            pruneImportReceipts(db, uid);
        }
        if (!anyFolderSkipped) {
            std::string sql = "DELETE FROM document_mutations WHERE kind = ?";
            if (!retainedOpIds.empty()) {
                sql += " AND mutation_id NOT IN (";
                for (std::size_t i = 0; i < retainedOpIds.size(); ++i) {
                    sql += (i == 0 ? "?" : ", ?");
                }
                sql += ")";
            }
            Statement del(db, sql.c_str());
            del.text(std::string(kAssetOpCommitKind));
            for (const std::string& op : retainedOpIds) del.text(op);
            (void)del.done();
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
    // Copy-then-delete move grace tracker (CPP-23): per "<userId>:<projectId>", maps "<rel>\0<partialHash>" -> firstSeenMs.
    std::map<std::string, std::map<std::string, std::int64_t>> waitingCopies;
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
    GapOutcome stage(const GapRequest& request);
    GapOutcome importAsset(const GapRequest& request);
    GapOutcome discard(const GapRequest& request);
    GapOutcome localPath(const GapRequest& request) const;
    GapOutcome replaceBytes(const GapRequest& request);
    GapOutcome rescanAssets(const GapRequest& request);
    GapOutcome createProject(const GapRequest& request);
    GapOutcome disposeProjectFolder(const GapRequest& request);
    std::optional<Refusal> fill(const gapfiles::PinnedDir& stagingPinned, std::string_view partName,
                                const Json& params, bool trusted);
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
    try {
        // The Library writes (assets.manage.v1): a rename, a move, a favorite, a folder, a delete and a relink.
        if (assetmanage::handles(request.method)) return assetmanage::run(db.get(), database, assetsDir, request);
        if (request.method == "assets.stage") return stage(request);
        if (request.method == "assets.import") return importAsset(request);
        if (request.method == "assets.discard") return discard(request);
        if (request.method == "assets.localPath") return localPath(request);
        if (request.method == "assets.replaceBytes") return replaceBytes(request);
        if (request.method == "assets.rescan") return rescanAssets(request);
        if (request.method == "projects.create") return createProject(request);
        if (request.method == "projects.disposeFolder") return disposeProjectFolder(request);
        return failed(refuse(ErrorCode::Unsupported, "unknown method " + request.method, {{"capability", nullptr}}));
    } catch (const Refusal& error) {
        return failed(error);
    } catch (const store::Refusal& error) {
        GapOutcome out;
        out.error = error.error;
        return out;
    } catch (const std::exception& error) {
        GapOutcome out;
        out.error = WireError::make(ErrorCode::Internal, error.what());
        return out;
    } catch (...) {
        GapOutcome out;
        out.error = WireError::make(ErrorCode::Internal, "unexpected internal error in gap store");
        return out;
    }
}

// assets.stage (4.8): a staging file in the file system of the target, and its journal entry.
GapOutcome GapStore::Shared::stage(const GapRequest& request) {
    const Json& params = request.params;
    const std::string name = stringOf(params, "name");
    if (name.empty()) return failed(refuse(ErrorCode::Validation, "assets.stage needs a name"));
    std::string projectId = stringOf(params, "projectId");
    const std::string replaceId = stringOf(params, "replaceAssetId");
    std::string resolvedReplaceId;
    if (!replaceId.empty()) {
        const auto asset = findAsset(db.get(), request.userId, replaceId);
        if (!asset) return failed(refuse(ErrorCode::NotFound, "Asset not found"));
        if (!Limit::of(params).covers(request.userId, asset->projectId)) {
            return failed(outsideScope("Asset " + asset->id));
        }
        projectId = asset->projectId;
        resolvedReplaceId = asset->id;
    }

    std::optional<std::string> requestedAssetId;
    if (const auto it = params.find("assetId"); it != params.end() && !it->is_null()) {
        if (!it->is_string() || !protocol::isAssetId(it->get_ref<const std::string&>())) {
            return failed(refuse(ErrorCode::Validation, "assetId must be a 32-character lowercase hex id"));
        }
        if (!replaceId.empty()) {
            return failed(refuse(ErrorCode::Validation, "assets.stage cannot combine assetId and replaceAssetId"));
        }
        requestedAssetId = it->get<std::string>();
        // Exact-id replay check (direct row OR exact-path import receipt): return replayed without staging bytes.
        Statement existing(db.get(), "SELECT id, project_id FROM nodetool_assets WHERE id = ? AND user_id = ?");
        if (existing.text(*requestedAssetId).text(request.userId).row()) {
            const std::string existingProject = existing.columnText(1);
            if (!Limit::of(params).covers(request.userId, existingProject)) {
                return failed(outsideScope("Asset " + *requestedAssetId));
            }
            GapOutcome out;
            out.result = {{"handle", *requestedAssetId}, {"assetId", *requestedAssetId}, {"path", ""}, {"replayed", true}};
            return out;
        }
        if (const auto receipt = findImportReceipt(db.get(), request.userId, *requestedAssetId)) {
            if (const auto row = findAsset(db.get(), request.userId, receipt->assetId)) {
                if (!Limit::of(params).covers(request.userId, row->projectId)) {
                    return failed(outsideScope("Asset " + row->id));
                }
                GapOutcome out;
                out.result = {{"handle", *requestedAssetId}, {"assetId", row->id}, {"path", ""}, {"replayed", true}};
                return out;
            }
        }
        if (handles.contains(*requestedAssetId)) {
            return failed(refuse(ErrorCode::Conflict, "a staged file with this assetId is already active",
                                 {{"assetId", *requestedAssetId}}));
        }
    }

    const auto folder = folderOf(db.get(), request.userId, projectId);
    if (!folder) return failed(refuse(ErrorCode::NotFound, "the project has no folder on this machine", {{"projectId", projectId}}));
    if (!Limit::of(params).covers(request.userId, folder->projectId)) return failed(outsideScope("Project " + folder->projectId));

    std::error_code ec;
    const fs::path root = fs::canonical(folder->folder, ec);
    if (ec) return failed(refuse(ErrorCode::NotFound, "the project folder cannot be reached on this machine"));
    const auto rootDir = gapfiles::PinnedDir::openNoFollow(root);
    if (!rootDir) return failed(refuse(ErrorCode::GrantDenied, "the project folder cannot be opened safely without symlinks"));
    const std::set<std::string> declared = declaredNested(db.get(), request.userId, root);

    // Helper: walk existing ancestors of `relDir` beneath `rootDir` with O_NOFOLLOW so no symlinked
    // ancestor can ever redirect destination creation or publication outside the project (CPP-2).
    const auto validateAncestorsNoSymlink = [&](const std::string& relDir) -> std::optional<Refusal> {
        if (relDir.empty()) return std::nullopt;
        std::optional<gapfiles::PinnedDir> cur = rootDir->duplicate();
        if (!cur) return refuse(ErrorCode::Internal, "cannot duplicate project root handle");
        std::size_t pos = 0;
        while (pos < relDir.size()) {
            const std::size_t slash = std::min(relDir.find('/', pos), relDir.size());
            const std::string part = relDir.substr(pos, slash - pos);
            pos = slash + 1;
            if (part.empty()) continue;
            const auto st = cur->statEntry(part);
            if (st.status == gapfiles::FileFactsStatus::NotFound) return std::nullopt; // Remaining dirs will be created via PinnedDir.
            if (st.status == gapfiles::FileFactsStatus::Error) {
                return refuse(ErrorCode::Validation, "Path '" + relDir + "' cannot be inspected safely");
            }
            auto child = cur->openChildDir(part);
            if (!child) {
                return refuse(ErrorCode::Validation, "Path '" + relDir + "' traverses a symlink or non-directory");
            }
            cur = std::move(child);
        }
        return std::nullopt;
    };

    Handle handle;
    handle.handle = requestedAssetId.value_or(transport::randomHex32());
    handle.connection = request.connection;
    handle.userId = request.userId;
    handle.projectId = folder->projectId;
    handle.replaceAssetId = std::move(resolvedReplaceId);
    handle.folder = root;
    handle.name = name;
    handle.contentType = normalizeContentType(stringOf(params, "contentType"), name);

    const bool hasBytesGrant = request.trusted || request.canWriteBytes;
    const auto pathIt = params.find("path");
    const bool hasExactPath = pathIt != params.end() && !pathIt->is_null();
    if (hasExactPath) {
        if (!replaceId.empty()) {
            return failed(refuse(ErrorCode::Validation, "assets.stage cannot combine path and replaceAssetId"));
        }
        if (!pathIt->is_string() || pathIt->get_ref<const std::string&>().empty()) {
            return failed(refuse(ErrorCode::Validation, "path must be a non-empty string"));
        }
        const std::string rawPath = pathIt->get<std::string>();
        const auto key = workspaceKey(rawPath);
        if (!key) {
            return failed(refuse(ErrorCode::Validation, "Path '" + rawPath + "' is outside the workspace or inside .nodetool/"));
        }
        if (coversNested(root, declared, *key)) {
            return failed(refuse(ErrorCode::Validation, "Path '" + *key + "' is in the folder of another project inside this one"));
        }
        const std::string parentRel = parentDirOf(*key);
        if (auto ancErr = validateAncestorsNoSymlink(parentRel)) return failed(std::move(*ancErr));
        const std::string leafName = wire::pathUtf8(wire::pathFromUtf8(*key).filename());
        std::optional<FileFacts> diskFacts;
        if (const auto parentDir = rootDir->openRelativeDir(parentRel.empty() ? fs::path() : wire::pathFromUtf8(parentRel))) {
            const auto leafStat = parentDir->statEntry(leafName);
            if (leafStat.status == gapfiles::FileFactsStatus::Ok) {
                if (!leafStat.facts.regular) {
                    return failed(refuse(ErrorCode::Validation, "Path '" + *key + "' is not a regular file path"));
                }
                diskFacts = leafStat.facts;
            } else if (leafStat.status == gapfiles::FileFactsStatus::Error) {
                return failed(refuse(ErrorCode::Validation, "Path '" + *key + "' cannot be inspected safely"));
            }
        }
        const auto existingOwners =
            findExistingExactPathOwners(db.get(), request.userId, handle.projectId, root, *key, diskFacts);
        if (existingOwners.size() > 1U) {
            return failed(refuse(ErrorCode::Conflict, "Path '" + *key + "' matches multiple existing assets"));
        }
        if ((diskFacts.has_value() || !existingOwners.empty()) && !hasBytesGrant) {
            return failed(refuse(ErrorCode::GrantDenied,
                                 "overwriting an existing file or asset via exact path requires assets.write on bytes"));
        }
        handle.target = *key;
        handle.exactPath = true;
    } else {
        std::string dirKey = std::string(kImportedDir);
        if (const auto dirIt = params.find("directory"); dirIt != params.end() && !dirIt->is_null()) {
            if (!dirIt->is_string()) {
                return failed(refuse(ErrorCode::Validation, "directory must be a string"));
            }
            const std::string rawDir = trimmed(dirIt->get<std::string>());
            if (rawDir.empty()) {
                dirKey.clear();
            } else {
                const auto validated = workspaceKey(rawDir);
                if (!validated) {
                    return failed(refuse(ErrorCode::Validation,
                                         "Path '" + rawDir + "' is outside the workspace or inside .nodetool/"));
                }
                if (coversNested(root, declared, *validated)) {
                    return failed(refuse(ErrorCode::Validation,
                                         "Path '" + *validated + "' is in the folder of another project inside this one"));
                }
                dirKey = *validated;
            }
        }
        if (auto ancErr = validateAncestorsNoSymlink(dirKey)) return failed(std::move(*ancErr));

        // The first free name, as claimFile of asset-services picks it: not a
        // name in the directory, not the file of a row, not the target of a handle.
        std::set<std::string> taken;
        if (const auto scanPinned = rootDir->openRelativeDir(dirKey.empty() ? fs::path() : wire::pathFromUtf8(dirKey))) {
            if (const auto names = scanPinned->listEntryNames()) {
                for (const auto& entryName : *names) taken.insert(gapfiles::foldPathCaseInsensitive(entryName));
            }
        }
        for (const auto& [key, other] : handles) {
            if (other.folder == handle.folder && parentDirOf(other.target) == dirKey) {
                taken.insert(gapfiles::foldPathCaseInsensitive(wire::pathUtf8(wire::pathFromUtf8(other.target).filename())));
            }
        }
        const std::string stem = fileStem(name, handle.contentType);
        const std::string suffix = "." + fileExtension(handle.contentType);
        for (int n = 1; n <= kMaxFileSuffix && handle.target.empty(); ++n) {
            const std::string fileName = (n == 1 ? stem : stem + "-" + std::to_string(n)) + suffix;
            if (taken.contains(gapfiles::foldPathCaseInsensitive(fileName))) continue;
            const std::string path = dirKey.empty() ? fileName : dirKey + "/" + fileName;
            if (projectHasPathOwner(db.get(), request.userId, handle.projectId, root, path)) continue;
            handle.target = path;
        }
        if (handle.target.empty()) return failed(refuse(ErrorCode::InUse, "no free file name for " + stem + suffix));
    }

    const auto stagingPinned = rootDir->openOrCreateRelativeDir(wire::pathFromUtf8(kStagingDir));
    if (!stagingPinned) {
        return failed(refuse(ErrorCode::GrantDenied, "staging directory cannot be opened or created safely without symlinks"));
    }
    const std::string partName = handle.handle + ".part";
    const std::string journalName = handle.handle + ".json";
    handle.staging = stagingPinned->path() / wire::pathFromUtf8(partName);
    handle.journal = stagingPinned->path() / wire::pathFromUtf8(journalName);
    if (stagingPinned->createExclusiveEntry(partName) != Created::Done) {
        return failed(refuse(ErrorCode::Internal, "cannot create the staging file: " + gapfiles::lastError()));
    }
    if (!stagingPinned->writeRelativeDurable(wire::pathFromUtf8(journalName), journalOf(handle, instanceId, "staged").dump())) {
        (void)stagingPinned->unlinkEntry(partName);
        return failed(refuse(ErrorCode::Internal, "cannot write the journal entry"));
    }
    GapOutcome out;
    out.result = {{"handle", handle.handle}, {"assetId", handle.handle}, {"path", wire::pathUtf8(handle.staging)}};
    registerStaged(handle);
    handles.emplace(handle.handle, std::move(handle));
    return out;
}

// The fill of 4.8 for a `source`: the daemon copies it into the staging file
// through the already-pinned staging directory handle without following symlinks (CARBON-ASSET-CPP-4).
std::optional<Refusal> GapStore::Shared::fill(const gapfiles::PinnedDir& stagingPinned, std::string_view partName,
                                              const Json& params, bool trusted) {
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
    if (!stagingPinned.copyIntoExistingEntry(sourcePath, partName)) {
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
        // A repeat after the commit (or an assetId replay from assets.stage):
        // check direct row (handle == assetId) first, then durable exact-path import receipt (CPP-10).
        if (const auto row = findAsset(db.get(), request.userId, id)) {
            if (!Limit::of(params).covers(request.userId, row->projectId)) return failed(outsideScope("Asset " + id));
            GapOutcome out;
            out.result = {{"replayed", true}};
            out.payloadProcedure = "assets.get";
            out.payloadInput = Json{{"id", row->id}}.dump();
            return out;
        }
        if (const auto receipt = findImportReceipt(db.get(), request.userId, id)) {
            if (const auto row = findAsset(db.get(), request.userId, receipt->assetId)) {
                if (!Limit::of(params).covers(request.userId, row->projectId)) return failed(outsideScope("Asset " + row->id));
                GapOutcome out;
                out.result = {{"replayed", true}};
                out.payloadProcedure = "assets.get";
                out.payloadInput = Json{{"id", row->id}}.dump();
                return out;
            }
        }
        return failed(refuse(ErrorCode::NotFound, "no staged file has this handle", {{"handle", id}}));
    }
    Handle& handle = found->second;
    if (!Limit::of(params).covers(request.userId, handle.projectId)) return failed(outsideScope("Project " + handle.projectId));

    // Validate optional string provenance fields before touching disk.
    const auto validateOptionalString = [&](const char* key, bool& present, std::optional<std::string>& outVal) -> std::optional<Refusal> {
        const auto it = params.find(key);
        if (it == params.end()) {
            present = false;
            outVal = std::nullopt;
            return std::nullopt;
        }
        present = true;
        if (it->is_null()) {
            outVal = std::nullopt;
            return std::nullopt;
        }
        if (!it->is_string()) {
            return refuse(ErrorCode::Validation, std::string(key) + " must be a string or null");
        }
        const std::string v = it->get<std::string>();
        outVal = v.empty() ? std::nullopt : std::optional<std::string>(v);
        return std::nullopt;
    };
    bool hasWorkflowId = false;
    bool hasNodeId = false;
    bool hasJobId = false;
    bool hasTimelineId = false;
    bool hasSketchDocumentId = false;
    std::optional<std::string> workflowId;
    std::optional<std::string> nodeId;
    std::optional<std::string> jobId;
    std::optional<std::string> timelineId;
    std::optional<std::string> sketchDocumentId;
    if (auto err = validateOptionalString("workflowId", hasWorkflowId, workflowId)) return failed(std::move(*err));
    if (auto err = validateOptionalString("nodeId", hasNodeId, nodeId)) return failed(std::move(*err));
    if (auto err = validateOptionalString("jobId", hasJobId, jobId)) return failed(std::move(*err));
    if (auto err = validateOptionalString("timelineId", hasTimelineId, timelineId)) return failed(std::move(*err));
    if (auto err = validateOptionalString("sketchDocumentId", hasSketchDocumentId, sketchDocumentId)) return failed(std::move(*err));

    const Ordered sent = params.contains("metadata") && params["metadata"].is_object()
                             ? stripServerOwnedKeys(Ordered::parse(params["metadata"].dump(), nullptr, false))
                             : Ordered::object();
    bool hasDurationParam = false;
    std::optional<double> duration;
    if (const auto it = params.find("duration"); it != params.end()) {
        hasDurationParam = true;
        if (it->is_null()) {
            duration = std::nullopt;
        } else if (it->is_number()) {
            const double value = it->get<double>();
            if (!std::isfinite(value) || value < 0.0) {
                return failed(refuse(ErrorCode::Validation, "duration must be a non-negative finite number or null"));
            }
            duration = value;
        } else {
            return failed(refuse(ErrorCode::Validation, "duration must be a non-negative finite number or null"));
        }
    } else if (const auto metaDur = sent.find("duration"); metaDur != sent.end() && metaDur->is_number()) {
        const double value = metaDur->get<double>();
        if (std::isfinite(value) && value >= 0.0) {
            hasDurationParam = true;
            duration = value;
        }
    }

    // Q5: serialize project-folder file mutations with FolderLock before reading/writing project files or DB transactions.
    gapnames::FolderLockSet folderLocks;
    if (!folderLocks.acquire(database, {{handle.userId, handle.projectId}})) {
        return failed(refuse(ErrorCode::Busy, "the folder lock of project " + handle.projectId + " was not taken"));
    }

    std::error_code ec;
    const fs::path root = fs::canonical(handle.folder, ec);
    if (ec) return failed(refuse(ErrorCode::NotFound, "the project folder cannot be reached on this machine"));
    const auto rootDir = gapfiles::PinnedDir::openNoFollow(root);
    const auto stagingPinned = rootDir ? rootDir->openRelativeDir(wire::pathFromUtf8(kStagingDir)) : std::nullopt;
    if (!rootDir || !stagingPinned) {
        return failed(refuse(ErrorCode::GrantDenied, "project or staging directory cannot be opened safely without symlinks"));
    }
    const std::string partName = handle.handle + ".part";
    const std::string journalName = handle.handle + ".json";

    if (auto refusal = fill(*stagingPinned, partName, params, request.trusted)) return failed(std::move(*refusal));
    // CPP-15: durably sync client-written/filled staging bytes BEFORE publishing to the project namespace.
    if (!stagingPinned->syncEntry(partName)) {
        const auto st = stagingPinned->statEntry(partName);
        if (st.status == gapfiles::FileFactsStatus::NotFound) {
            return failed(refuse(ErrorCode::NotFound, "the staging file is gone", {{"handle", id}}));
        }
        return failed(refuse(ErrorCode::Internal, "cannot sync the staging file before publication"));
    }
    FileFacts stagedFacts{};
    const auto hashes = hashesOfEntry(*stagingPinned, partName, &stagedFacts);
    if (!hashes) return failed(refuse(ErrorCode::NotFound, "the staging file is gone or unreadable", {{"handle", id}}));

    const std::string parentRel = parentDirOf(handle.target);
    const std::string leafName = wire::pathUtf8(wire::pathFromUtf8(handle.target).filename());

    if (handle.exactPath) {
        const std::set<std::string> declared = declaredNested(db.get(), handle.userId, root);
        if (coversNested(root, declared, handle.target)) {
            return failed(refuse(ErrorCode::Validation, "Path '" + handle.target + "' is in the folder of another project inside this one"));
        }
        const auto destParent = rootDir->openOrCreateRelativeDir(parentRel.empty() ? fs::path() : wire::pathFromUtf8(parentRel));
        if (!destParent) {
            return failed(refuse(ErrorCode::Validation, "the target path traverses a symlink or leaves the project folder"));
        }
        const auto beforeStat = destParent->statEntry(leafName);
        if (beforeStat.status == gapfiles::FileFactsStatus::Error ||
            (beforeStat.status == gapfiles::FileFactsStatus::Ok && !beforeStat.facts.regular)) {
            return failed(refuse(ErrorCode::Validation, "the target path is not a regular file inside the project folder"));
        }
        const bool existedBefore = (beforeStat.status == gapfiles::FileFactsStatus::Ok);
        const std::optional<FileFacts> beforeFacts = existedBefore ? std::optional<FileFacts>(beforeStat.facts) : std::nullopt;

        // CPP-4: filesystem-aware ownership resolution across canonical project + case/Unicode/inode aliases.
        const auto owners = findExistingExactPathOwners(db.get(), handle.userId, handle.projectId, root, handle.target, beforeFacts);
        if (owners.size() > 1U) {
            return failed(refuse(ErrorCode::Conflict, "Path '" + handle.target + "' matches multiple existing assets"));
        }
        std::optional<AssetRow> existingRow = owners.empty() ? std::nullopt : std::optional<AssetRow>(owners.front());
        if (existingRow && isSystemEntityMetadata(metadataOf(existingRow->metadata))) {
            return failed(refuse(ErrorCode::Validation, "A shipped style preset cannot be changed"));
        }
        // CPP-1: overwriting an existing asset row OR an existing unindexed file requires bytes-write grant.
        if ((existingRow || existedBefore) && !(request.trusted || request.canWriteBytes)) {
            return failed(refuse(ErrorCode::GrantDenied,
                                 "overwriting an existing file or asset via exact path requires assets.write on bytes"));
        }

        std::optional<Hashes> beforeHashes;
        if (existedBefore) {
            FileFacts readFacts{};
            beforeHashes = hashesOfEntry(*destParent, leafName, &readFacts);
            if (!beforeHashes || readFacts.device != beforeFacts->device || readFacts.inode != beforeFacts->inode) {
                return failed(refuse(ErrorCode::Internal, "cannot read existing asset file before replacement"));
            }
        }

        const std::string backupName = handle.handle + ".bak";
        if (existedBefore && !destParent->copyRegularEntryToFile(leafName, *stagingPinned, backupName)) {
            return failed(refuse(ErrorCode::Internal, "cannot back up existing asset file: " + gapfiles::lastError()));
        }

        const std::string targetAssetId = existingRow ? existingRow->id : handle.handle;
        const std::string effectiveWorkspacePath = (existingRow && existedBefore && existingRow->workspacePath)
                                                       ? *existingRow->workspacePath
                                                       : handle.target;
        const std::string updatedAt = existingRow ? nextIsoAfter(existingRow->updatedAt) : nowIso();
        const bool commitMarker = hasDocumentMutationsTable(db.get());
        Json replaceEntry = {
            {"handle", handle.handle},
            {"opId", handle.handle},
            {"hasCommitMarker", commitMarker},
            {"assetId", targetAssetId},
            {"userId", handle.userId},
            {"projectId", handle.projectId},
            {"folder", wire::pathUtf8(root)},
            {"target", effectiveWorkspacePath},
            {"exactPath", true},
            {"state", "replacing"},
            {"existedBefore", existedBefore},
            {"backup", existedBefore ? backupName : std::string()},
            {"prevUpdatedAt", existingRow ? existingRow->updatedAt : std::string()},
            {"nextUpdatedAt", updatedAt},
            {"newSha256", hashes->full},
            {"newPartialHash", hashes->partial},
            {"origSha256", beforeHashes ? beforeHashes->full : std::string()},
            {"daemon", instanceId},
        };
        if (!stagingPinned->writeRelativeDurable(wire::pathFromUtf8(journalName), replaceEntry.dump())) {
            if (existedBefore) (void)stagingPinned->unlinkEntry(backupName);
            return failed(refuse(ErrorCode::Internal, "cannot write the replacement journal entry"));
        }

        const auto rollbackTarget = [&](const std::optional<FileFacts>& placedOpt) -> bool {
            FileFacts curFacts{};
            const auto curH = hashesOfEntry(*destParent, leafName, &curFacts);
            if (!curH) return false;
            if (existedBefore && beforeHashes && curH->full == beforeHashes->full) return true;
            const bool identityOk = !placedOpt || (curFacts.device == placedOpt->device && curFacts.inode == placedOpt->inode);
            if (curH->full != hashes->full || !identityOk) return false;
            if (existedBefore) return stagingPinned->copyRegularEntryToFile(backupName, *destParent, leafName);
            return destParent->unlinkIfIdentityMatches(leafName, curFacts.device, curFacts.inode, hashes->full) ==
                   gapfiles::DisposeResult::Clean;
        };

        bool crossDevice = false;
        gapfiles::PlaceResult placedRes = destParent->moveFromPinnedReplace(*stagingPinned, partName, leafName, &crossDevice);
        if (placedRes == gapfiles::PlaceResult::Failed && crossDevice) {
            // CPP-14: copy fallback also returns PlaceResult distinguishing SyncFailed from pre-publish Failed.
            placedRes = destParent->copyFileReplace(handle.staging, leafName);
        }
        if (placedRes == gapfiles::PlaceResult::SyncFailed) {
            const auto afterStat = destParent->statEntry(leafName);
            const auto placedOpt = afterStat.status == gapfiles::FileFactsStatus::Ok
                                       ? std::optional<FileFacts>(afterStat.facts)
                                       : std::nullopt;
            const bool restored = rollbackTarget(placedOpt);
            if (restored) {
                if (existedBefore) (void)stagingPinned->unlinkEntry(backupName);
                (void)stagingPinned->unlinkEntry(partName);
                (void)stagingPinned->unlinkEntry(journalName);
            } else {
                (void)stagingPinned->unlinkEntry(partName);
            }
            unregisterStaged(handle.handle);
            handles.erase(found);
            return failed(refuse(ErrorCode::Internal, "cannot sync directory after writing exact-path asset"));
        }
        if (placedRes != gapfiles::PlaceResult::Done) {
            const std::string why = gapfiles::lastError();
            if (existedBefore) (void)stagingPinned->unlinkEntry(backupName);
            (void)stagingPinned->writeRelativeDurable(wire::pathFromUtf8(journalName), journalOf(handle, instanceId, "staged").dump());
            return failed(refuse(ErrorCode::Internal, "cannot write exact-path asset: " + why));
        }

        const auto afterStat = destParent->statEntry(leafName);
        const std::optional<FileFacts> placedOpt = afterStat.status == gapfiles::FileFactsStatus::Ok
                                                       ? std::optional<FileFacts>(afterStat.facts)
                                                       : std::nullopt;
        const FileFacts placed = placedOpt.value_or(stagedFacts);
        replaceEntry["state"] = "replaced";
        replaceEntry["device"] = placed.device;
        replaceEntry["inode"] = placed.inode;
        replaceEntry["size"] = placed.size;
        replaceEntry["mtimeMs"] = placed.mtimeMs;
        (void)stagingPinned->writeRelativeDurable(wire::pathFromUtf8(journalName), replaceEntry.dump());

        bool written = false;
        bool changed = false;
        {
            Transaction tx(db.get());
            written = tx.open();
            if (written) {
                if (existingRow) {
                    Ordered merged = metadataOf(existingRow->metadata);
                    if (!merged.is_object()) merged = Ordered::object();
                    for (const auto& [k, v] : sent.items()) merged[k] = v;
                    const std::string metadata = withFingerprint(merged, placed, hashes->partial).dump();

                    std::string sql =
                        "UPDATE nodetool_assets SET name = ?, content_type = ?, workspace_path = ?, size = ?, metadata = ?, "
                        "content_hash = NULL, updated_at = ?";
                    if (hasDurationParam) sql += ", duration = ?";
                    if (hasWorkflowId) sql += ", workflow_id = ?";
                    if (hasNodeId) sql += ", node_id = ?";
                    if (hasJobId) sql += ", job_id = ?";
                    if (hasTimelineId) sql += ", timeline_id = ?";
                    if (hasSketchDocumentId) sql += ", sketch_document_id = ?";
                    sql += " WHERE id = ? AND user_id = ?";
                    Statement update(db.get(), sql.c_str());
                    update.text(handle.name).text(handle.contentType).text(effectiveWorkspacePath)
                        .integer(static_cast<std::int64_t>(placed.size))
                        .text(metadata).text(updatedAt);
                    if (hasDurationParam) update.realOrNull(duration);
                    if (hasWorkflowId) update.textOrNull(workflowId);
                    if (hasNodeId) update.textOrNull(nodeId);
                    if (hasJobId) update.textOrNull(jobId);
                    if (hasTimelineId) update.textOrNull(timelineId);
                    if (hasSketchDocumentId) update.textOrNull(sketchDocumentId);
                    written = update.text(existingRow->id).text(handle.userId).done();
                    changed = written && sqlite3_changes(db.get()) > 0;
                } else {
                    const std::string metadata = withFingerprint(sent, placed, hashes->partial).dump();
                    const std::string parentId = stringOf(params, "parentId");
                    Statement insert(db.get(),
                                     "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, workspace_path, size, duration, "
                                     "metadata, workflow_id, node_id, job_id, timeline_id, sketch_document_id, favorite, created_at, updated_at) "
                                     "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)");
                    written = insert.text(handle.handle).text(handle.userId).text(handle.projectId)
                                  .text(parentId.empty() ? handle.userId : parentId)
                                  .text(handle.name).text(handle.contentType).text(effectiveWorkspacePath)
                                  .integer(static_cast<std::int64_t>(placed.size)).realOrNull(duration)
                                  .text(metadata).textOrNull(workflowId).textOrNull(nodeId).textOrNull(jobId)
                                  .textOrNull(timelineId).textOrNull(sketchDocumentId)
                                  .text(updatedAt).text(updatedAt).done();
                    changed = written;
                }
                // CPP-10 & CPP-11: persist replay receipt (handle -> targetAssetId) and op commit marker in the exact same transaction.
                if (changed) {
                    written = recordImportReceipt(db.get(), handle.userId, handle.handle, targetAssetId, handle.projectId, updatedAt) &&
                              recordAssetOpCommit(db.get(), handle.userId, handle.handle, targetAssetId, handle.projectId,
                                                  effectiveWorkspacePath, updatedAt);
                }
                if (written && changed) written = tx.commit();
            }
        }
        if (!written || !changed) {
            const bool restored = rollbackTarget(placedOpt);
            if (restored) {
                if (existedBefore) (void)stagingPinned->unlinkEntry(backupName);
                (void)stagingPinned->unlinkEntry(partName);
                (void)stagingPinned->unlinkEntry(journalName);
            } else {
                (void)stagingPinned->unlinkEntry(partName);
            }
            unregisterStaged(handle.handle);
            handles.erase(found);
            return failed(refuse(ErrorCode::Internal, "the asset row was not written"));
        }

        if (existedBefore) (void)stagingPinned->unlinkEntry(backupName);
        (void)stagingPinned->unlinkEntry(partName);
        (void)stagingPinned->unlinkEntry(journalName);
        deleteAssetOpCommit(db.get(), handle.userId, handle.handle);
        if (existingRow) {
            deleteDerivedFiles(assetsDir, handle.userId, existingRow->id, handle.contentType, false);
        }
        GapOutcome out = assetOutcome(targetAssetId, handle.projectId,
                                      existingRow ? wire::Change::Updated : wire::Change::Created,
                                      updatedAt, handle.userId);
        out.result = {{"replayed", false}};
        unregisterStaged(handle.handle);
        handles.erase(found);
        return out;
    }

    // Publish (non-exact-path): pin destination parent without following symlinks (CPP-2).
    const auto destParent = rootDir->openOrCreateRelativeDir(parentRel.empty() ? fs::path() : wire::pathFromUtf8(parentRel));
    if (!destParent) {
        return failed(refuse(ErrorCode::Validation, "the destination directory traverses a symlink or cannot be created safely"));
    }

    Json entry = journalOf(handle, instanceId, "publishing");
    entry["device"] = stagedFacts.device;
    entry["inode"] = stagedFacts.inode;
    entry["size"] = stagedFacts.size;
    entry["mtimeMs"] = stagedFacts.mtimeMs;
    entry["sha256"] = hashes->full;
    if (!stagingPinned->writeRelativeDurable(wire::pathFromUtf8(journalName), entry.dump())) {
        return failed(refuse(ErrorCode::Internal, "cannot write the journal entry"));
    }
    crashIf(ImportCrash::BeforePublish);

    const auto backToStaged = [&] {
        (void)stagingPinned->writeRelativeDurable(wire::pathFromUtf8(journalName), journalOf(handle, instanceId, "staged").dump());
    };
    std::uint64_t ownDevice = stagedFacts.device;
    std::uint64_t ownInode = stagedFacts.inode;
    bool dirSyncFailed = false;
    switch (destParent->renameFromPinnedExclusive(*stagingPinned, partName, leafName, refuseRename)) {
    case Renamed::Done:
        entry["state"] = "published";
        if (!destParent->sync() || !stagingPinned->sync()) dirSyncFailed = true;
        break;
    case Renamed::Exists:
        backToStaged();
        return failed(refuse(ErrorCode::InUse, "a file with the target name exists", {{"path", handle.target}}));
    case Renamed::Failed:
        backToStaged();
        return failed(refuse(ErrorCode::Internal, "cannot publish the staging file: " + gapfiles::lastError()));
    case Renamed::Refused: {
        entry["state"] = "copying";
        entry.erase("device");
        entry.erase("inode");
        if (!stagingPinned->writeRelativeDurable(wire::pathFromUtf8(journalName), entry.dump())) {
            backToStaged();
            return failed(refuse(ErrorCode::Internal, "cannot write the journal entry"));
        }
        crashIf(ImportCrash::BeforeCopyTarget);
        if (const Created made = destParent->createExclusiveEntry(leafName); made != Created::Done) {
            const std::string why = gapfiles::lastError();
            backToStaged();
            return failed(made == Created::Exists ? refuse(ErrorCode::InUse, "a file with the target name exists", {{"path", handle.target}})
                                                  : refuse(ErrorCode::Internal, "cannot create the target: " + why));
        }
        crashIf(ImportCrash::AfterCopyTarget);
        const auto madeStat = destParent->statEntry(leafName);
        if (madeStat.status == gapfiles::FileFactsStatus::Ok && madeStat.facts.regular) {
            ownDevice = madeStat.facts.device;
            ownInode = madeStat.facts.inode;
            entry["device"] = ownDevice;
            entry["inode"] = ownInode;
        }
        if (madeStat.status != gapfiles::FileFactsStatus::Ok ||
            !stagingPinned->writeRelativeDurable(wire::pathFromUtf8(journalName), entry.dump())) {
            if (madeStat.status == gapfiles::FileFactsStatus::Ok) {
                (void)destParent->unlinkIfIdentityMatches(leafName, ownDevice, ownInode);
            }
            backToStaged();
            return failed(refuse(ErrorCode::Internal, "cannot write the journal entry"));
        }
        if (!destParent->copyIntoExistingEntry(handle.staging, leafName)) {
            const std::string why = gapfiles::lastError();
            (void)destParent->unlinkIfIdentityMatches(leafName, ownDevice, ownInode);
            backToStaged();
            return failed(refuse(ErrorCode::Internal, "cannot copy the staging file to the target: " + why));
        }
        if (!destParent->sync()) dirSyncFailed = true;
        const auto copiedStat = destParent->statEntry(leafName);
        entry["state"] = "copied";
        entry["size"] = copiedStat.status == gapfiles::FileFactsStatus::Ok ? copiedStat.facts.size : stagedFacts.size;
        entry["mtimeMs"] = copiedStat.status == gapfiles::FileFactsStatus::Ok ? copiedStat.facts.mtimeMs : stagedFacts.mtimeMs;
        if (!dirSyncFailed) (void)stagingPinned->unlinkEntry(partName);
        break;
    }
    }
    if (dirSyncFailed) {
        const auto disposed = destParent->unlinkIfIdentityMatches(leafName, ownDevice, ownInode, hashes->full);
        if (disposed == gapfiles::DisposeResult::Clean) {
            (void)stagingPinned->unlinkEntry(partName);
            (void)stagingPinned->unlinkEntry(journalName);
        } else {
            (void)stagingPinned->unlinkEntry(partName);
        }
        unregisterStaged(handle.handle);
        handles.erase(found);
        return failed(refuse(ErrorCode::Internal, "cannot sync destination directory after publishing staging file"));
    }
    (void)stagingPinned->writeRelativeDurable(wire::pathFromUtf8(journalName), entry.dump());
    crashIf(ImportCrash::AfterPublish);

    const auto placedStat = destParent->statEntry(leafName);
    const FileFacts placed = placedStat.status == gapfiles::FileFactsStatus::Ok ? placedStat.facts : stagedFacts;
    const std::string metadata = withFingerprint(sent, placed, hashes->partial).dump();
    const std::string now = nowIso();
    const std::string parentId = stringOf(params, "parentId");
    bool committed = false;
    {
        Transaction tx(db.get());
        if (tx.open()) {
            Statement insert(db.get(),
                             "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, workspace_path, size, duration, "
                             "metadata, workflow_id, node_id, job_id, timeline_id, sketch_document_id, favorite, created_at, updated_at) "
                             "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)");
            insert.text(handle.handle).text(handle.userId).text(handle.projectId).text(parentId.empty() ? handle.userId : parentId)
                .text(handle.name).text(handle.contentType).text(handle.target).integer(static_cast<std::int64_t>(placed.size))
                .realOrNull(duration)
                .text(metadata).textOrNull(workflowId).textOrNull(nodeId).textOrNull(jobId)
                .textOrNull(timelineId).textOrNull(sketchDocumentId).text(now).text(now);
            if (insert.done() &&
                recordImportReceipt(db.get(), handle.userId, handle.handle, handle.handle, handle.projectId, now)) {
                committed = tx.commit();
            }
        }
    }
    if (!committed) {
        const auto disposed = destParent->unlinkIfIdentityMatches(leafName, ownDevice, ownInode, hashes->full);
        (void)stagingPinned->unlinkEntry(partName);
        if (disposed == gapfiles::DisposeResult::Clean) (void)stagingPinned->unlinkEntry(journalName);
        unregisterStaged(handle.handle);
        handles.erase(found);
        return failed(refuse(ErrorCode::Internal, "the asset row was not written"));
    }
    crashIf(ImportCrash::AfterRow);
    (void)stagingPinned->unlinkEntry(partName);
    (void)stagingPinned->unlinkEntry(journalName);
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
        dropHandleFiles(found->second.folder, found->second.handle);
        unregisterStaged(found->first);
        handles.erase(found);
        return {};
    }
    if (const auto row = findAsset(db.get(), request.userId, id)) {
        if (!Limit::of(params).covers(request.userId, row->projectId)) return failed(outsideScope("Asset " + id));
        return failed(refuse(ErrorCode::Conflict, "the handle reached an import", {{"handle", id}, {"assetId", row->id}}));
    }
    if (const auto receipt = findImportReceipt(db.get(), request.userId, id)) {
        if (const auto row = findAsset(db.get(), request.userId, receipt->assetId)) {
            if (!Limit::of(params).covers(request.userId, row->projectId)) return failed(outsideScope("Asset " + row->id));
            return failed(refuse(ErrorCode::Conflict, "the handle reached an import", {{"handle", id}, {"assetId", row->id}}));
        }
    }
    return failed(refuse(ErrorCode::NotFound, "no staged file has this handle", {{"handle", id}}));
}

// assets.localPath (G5): the absolute path of the file of an owned asset, for
// a trusted host that reads the file itself. The file of a project asset is a
// regular file inside its project folder. An asset with no workspace path is
// an old server asset, stored by id under <data folder>/assets. When
// `includeExternal: true` is set by a trusted session, a verified external_path
// (existing regular file matching recorded external_size and external_mtime)
// is also resolved.
GapOutcome GapStore::Shared::localPath(const GapRequest& request) const {
    const Json& params = request.params;
    const std::string id = stringOf(params, "id");
    if (id.empty()) return failed(refuse(ErrorCode::Validation, "assets.localPath needs an id"));
    bool includeExternal = false;
    if (const auto it = params.find("includeExternal"); it != params.end()) {
        if (!it->is_boolean()) return failed(refuse(ErrorCode::Validation, "includeExternal must be a boolean"));
        includeExternal = it->get<bool>();
        if (includeExternal && !request.trusted) {
            return failed(refuse(ErrorCode::GrantDenied, "includeExternal requires a trusted session"));
        }
    }
    const auto row = findAsset(db.get(), request.userId, id);
    if (!row) return failed(refuse(ErrorCode::NotFound, "Asset not found"));
    if (!Limit::of(params).covers(request.userId, row->projectId)) return failed(outsideScope("Asset " + id));
    std::optional<fs::path> path;
    if (row->externalPath && !row->externalPath->empty()) {
        if (includeExternal) {
            path = verifiedExternalPath(*row->externalPath, metadataOf(row->metadata));
        }
    } else if (row->workspacePath && !row->workspacePath->empty()) {
        if (const auto folder = folderOf(db.get(), request.userId, row->projectId)) {
            if (const auto stored = pathUnder(folder->folder, *row->workspacePath)) path = fileInside(folder->folder, *stored);
        }
    } else {
        for (const fs::path& candidate : legacyFiles(assetsDir, request.userId, row->id, row->contentType)) {
            path = fileInside(assetsDir, candidate);
            if (path) break;
        }
    }
    if (!path) return failed(refuse(ErrorCode::NotFound, "The file of " + row->name + " cannot be reached on this machine", {{"id", id}}));
    GapOutcome out;
    out.result = {{"path", wire::pathUtf8(*path)}};
    return out;
}

// assets.replaceBytes: the staged bytes replace the file of an asset in its project folder,
// optionally updating name, parentId, favorite, tags, metadata (+ expectedMetadata CAS),
// contentType, duration, timelineId, and sketchDocumentId in the exact same SQLite transaction (TS-19).
GapOutcome GapStore::Shared::replaceBytes(const GapRequest& request) {
    const Json& params = request.params;
    const std::string id = stringOf(params, "id");
    const std::string handleId = stringOf(params, "handle");
    if (id.empty()) return failed(refuse(ErrorCode::Validation, "assets.replaceBytes needs an id"));
    if (handleId.empty()) return failed(refuse(ErrorCode::Validation, "assets.replaceBytes needs a handle"));

    // Validate all optional parameters before acquiring folder locks.
    std::optional<std::string> requestedContentType;
    if (const auto it = params.find("contentType"); it != params.end() && !it->is_null()) {
        if (!it->is_string() || it->get_ref<const std::string&>().empty()) {
            return failed(refuse(ErrorCode::Validation, "contentType must be a non-empty string"));
        }
        requestedContentType = it->get<std::string>();
    }
    bool hasDurationParam = false;
    std::optional<double> explicitDuration;
    if (const auto it = params.find("duration"); it != params.end()) {
        hasDurationParam = true;
        if (it->is_null()) {
            explicitDuration = std::nullopt;
        } else if (it->is_number()) {
            const double value = it->get<double>();
            if (!std::isfinite(value) || value < 0.0) {
                return failed(refuse(ErrorCode::Validation, "duration must be a non-negative finite number or null"));
            }
            explicitDuration = value;
        } else {
            return failed(refuse(ErrorCode::Validation, "duration must be a non-negative finite number or null"));
        }
    }
    std::optional<std::string> requestedName;
    if (const auto it = params.find("name"); it != params.end()) {
        if (!it->is_string()) return failed(refuse(ErrorCode::Validation, "name must be a string"));
        requestedName = it->get<std::string>();
    }
    bool hasParentIdParam = false;
    std::optional<std::string> requestedParentId;
    if (const auto it = params.find("parentId"); it != params.end()) {
        hasParentIdParam = true;
        if (it->is_null()) {
            requestedParentId = std::nullopt;
        } else if (it->is_string()) {
            requestedParentId = it->get<std::string>();
        } else {
            return failed(refuse(ErrorCode::Validation, "parentId must be a string or null"));
        }
    }
    std::optional<bool> requestedFavorite;
    if (const auto it = params.find("favorite"); it != params.end()) {
        if (!it->is_boolean()) return failed(refuse(ErrorCode::Validation, "favorite must be true or false"));
        requestedFavorite = it->get<bool>();
    }
    bool hasTagsParam = false;
    Ordered normalizedTags;
    if (const auto it = params.find("tags"); it != params.end()) {
        if (!it->is_array()) return failed(refuse(ErrorCode::Validation, "tags must be an array of strings"));
        hasTagsParam = true;
        normalizedTags = Ordered::array();
        std::set<std::string> seen;
        for (const auto& entry : *it) {
            if (!entry.is_string()) return failed(refuse(ErrorCode::Validation, "tags must be an array of strings"));
            const std::string norm = gapnames::normalizeTag(entry.get_ref<const std::string&>());
            if (!norm.empty() && seen.insert(norm).second) normalizedTags.push_back(norm);
        }
    }
    bool hasTimelineIdParam = false;
    std::optional<std::string> requestedTimelineId;
    if (const auto it = params.find("timelineId"); it != params.end()) {
        hasTimelineIdParam = true;
        if (it->is_null()) requestedTimelineId = std::nullopt;
        else if (it->is_string()) requestedTimelineId = it->get<std::string>();
        else return failed(refuse(ErrorCode::Validation, "timelineId must be a string or null"));
    }
    bool hasSketchDocumentIdParam = false;
    std::optional<std::string> requestedSketchDocumentId;
    if (const auto it = params.find("sketchDocumentId"); it != params.end()) {
        hasSketchDocumentIdParam = true;
        if (it->is_null()) requestedSketchDocumentId = std::nullopt;
        else if (it->is_string()) requestedSketchDocumentId = it->get<std::string>();
        else return failed(refuse(ErrorCode::Validation, "sketchDocumentId must be a string or null"));
    }
    const bool hasExpectedMetadata = params.contains("expectedMetadata");
    const bool hasMetadataParam = params.contains("metadata") && params["metadata"].is_object();
    if (params.contains("metadata") && !params["metadata"].is_object()) {
        return failed(refuse(ErrorCode::Validation, "metadata must be an object"));
    }
    const bool hasMetadataOnlyUpdates = requestedName.has_value() || hasParentIdParam || requestedFavorite.has_value() ||
                                        hasTagsParam || hasExpectedMetadata || hasTimelineIdParam || hasSketchDocumentIdParam;
    if (hasMetadataOnlyUpdates && !(request.trusted || request.canWriteMetadata)) {
        return failed(refuse(ErrorCode::GrantDenied,
                             "combined metadata updates on assets.replaceBytes require assets.write on metadata"));
    }

    // CPP-5 & CPP-7: lock-and-reverify loop acquiring sorted FolderLocks over BOTH the asset's
    // live project AND the staging handle's project, retrying if the asset moved concurrently.
    const Limit scopeLimit = Limit::of(params);
    std::set<std::string> lockedProjects;
    gapnames::FolderLockSet folderLocks;
    std::optional<AssetRow> row;
    std::optional<ProjectFolder> folder;
    for (int attempt = 0; attempt < 8; ++attempt) {
        auto current = findAsset(db.get(), request.userId, id);
        if (!current) return failed(refuse(ErrorCode::NotFound, "Asset not found"));
        if (!scopeLimit.covers(request.userId, current->projectId)) return failed(outsideScope("Asset " + id));
        auto currentFolder = folderOf(db.get(), request.userId, current->projectId);
        if (!current->workspacePath || current->workspacePath->empty() || !currentFolder) {
            return failed(refuse(ErrorCode::Unsupported, "the asset has no file in a project folder", {{"capability", nullptr}}));
        }

        const auto hCheck = handles.find(handleId);
        if (hCheck == handles.end() || hCheck->second.userId != request.userId) {
            return failed(refuse(ErrorCode::NotFound, "no staged file has this handle", {{"handle", handleId}}));
        }
        // CPP-5: validate staging handle's project against caller scope and asset binding.
        if (!scopeLimit.covers(request.userId, hCheck->second.projectId)) {
            return failed(outsideScope("Staged handle " + handleId));
        }
        if (!hCheck->second.replaceAssetId.empty() && hCheck->second.replaceAssetId != current->id) {
            return failed(refuse(ErrorCode::Validation, "staged handle is bound to a different asset"));
        }

        std::set<std::string> needed{currentFolder->projectId};
        if (!hCheck->second.projectId.empty()) needed.insert(hCheck->second.projectId);
        if (needed == lockedProjects && !lockedProjects.empty()) {
            row = std::move(current);
            folder = std::move(currentFolder);
            break;
        }
        folderLocks = gapnames::FolderLockSet{};
        lockedProjects.clear();
        std::set<std::pair<std::string, std::string>> lockTargets;
        for (const auto& pid : needed) lockTargets.emplace(request.userId, pid);
        if (!folderLocks.acquire(database, lockTargets)) {
            return failed(refuse(ErrorCode::Busy, "the project folder lock was not taken"));
        }
        lockedProjects = std::move(needed);
    }
    if (!row || !folder) {
        return failed(refuse(ErrorCode::Busy, "asset project membership changed concurrently; try again"));
    }

    if (const auto expected = params.find("expectedUpdatedAt"); expected != params.end()) {
        if (!expected->is_string()) return failed(refuse(ErrorCode::Validation, "expectedUpdatedAt must be text"));
        if (*expected != row->updatedAt) return failed(refuse(ErrorCode::Conflict, "Asset changed. Reload it and try again."));
    }
    const Ordered currentMetadata = metadataOf(row->metadata);
    if (isSystemEntityMetadata(currentMetadata)) {
        return failed(refuse(ErrorCode::Validation, "A shipped style preset cannot be changed"));
    }
    if (hasExpectedMetadata) {
        if (Json::parse(currentMetadata.dump()) != params["expectedMetadata"]) {
            return failed(refuse(ErrorCode::Conflict, "Asset metadata changed. Reload it and try again."));
        }
    }
    const auto found = handles.find(handleId);
    if (found == handles.end() || found->second.userId != request.userId) {
        return failed(refuse(ErrorCode::NotFound, "no staged file has this handle", {{"handle", handleId}}));
    }
    Handle& handle = found->second;

    std::error_code ec;
    const fs::path root = fs::canonical(folder->folder, ec);
    if (ec) return failed(refuse(ErrorCode::NotFound, "the project folder cannot be reached on this machine"));
    const auto rootDir = gapfiles::PinnedDir::openNoFollow(root);
    if (!rootDir) return failed(refuse(ErrorCode::GrantDenied, "the project folder cannot be opened safely without symlinks"));
    const std::set<std::string> declared = declaredNested(db.get(), request.userId, root);

    // Pin the handle's staging directory before filling/reading so symlinks cannot redirect staging.
    const fs::path handleRootCanon = fs::canonical(handle.folder, ec);
    if (ec) return failed(refuse(ErrorCode::NotFound, "the staging folder cannot be reached on this machine"));
    const auto handleRootDir = gapfiles::PinnedDir::openNoFollow(handleRootCanon);
    const auto handleStagingPinned = handleRootDir ? handleRootDir->openRelativeDir(wire::pathFromUtf8(kStagingDir)) : std::nullopt;
    if (!handleRootDir || !handleStagingPinned) {
        return failed(refuse(ErrorCode::GrantDenied, "staging directory cannot be opened safely without symlinks"));
    }
    const std::string partName = handle.handle + ".part";
    const std::string handleJournalName = handle.handle + ".json";

    const bool foreign = holdsNested(root, declared, *row->workspacePath);
    const SplitPath currentSplit = splitPath(*row->workspacePath);
    const std::string oldLeafName = wire::pathUtf8(wire::pathFromUtf8(*row->workspacePath).filename());
    std::optional<gapfiles::PinnedDir> currentParentPinned;
    if (!foreign) {
        if (!pathUnder(root, *row->workspacePath)) {
            return failed(refuse(ErrorCode::Validation, "the asset path leaves the project folder"));
        }
        currentParentPinned =
            rootDir->openRelativeDir(currentSplit.directory.empty() ? fs::path() : wire::pathFromUtf8(currentSplit.directory));
        if (currentParentPinned) {
            const auto st = currentParentPinned->statEntry(oldLeafName);
            if (st.status == gapfiles::FileFactsStatus::Error ||
                (st.status == gapfiles::FileFactsStatus::Ok && !st.facts.regular)) {
                return failed(refuse(ErrorCode::Validation, "the asset path is not a regular file inside the project folder"));
            }
        }
    }

    // Resolve optional parentId & target directory (TS-19) before touching disk.
    std::optional<std::string> targetDirectory;
    std::optional<std::string> nextParentId = row->parentId;
    if (hasParentIdParam) {
        const bool byDir = assetdirs::listsByDirectory(row->projectId);
        if (!requestedParentId || requestedParentId->empty()) {
            if (byDir) {
                targetDirectory = std::string();
                nextParentId = request.userId;
            } else {
                nextParentId = std::nullopt;
            }
        } else if (*requestedParentId == request.userId) {
            if (byDir) targetDirectory = std::string();
            nextParentId = request.userId;
        } else if (const auto dirRef = assetdirs::parseDirectoryId(*requestedParentId)) {
            if (byDir) {
                if (dirRef->projectId != row->projectId &&
                    store::answeredProject(request.userId, dirRef->projectId) != store::answeredProject(request.userId, row->projectId)) {
                    return failed(refuse(ErrorCode::Validation, "That folder belongs to another project"));
                }
                targetDirectory = dirRef->path;
                nextParentId = request.userId;
            } else {
                return failed(refuse(ErrorCode::Validation, "Parent folder not found"));
            }
        } else {
            // Legacy folder row validation (same rules as asset_manage.cpp::resolveValidParent).
            if (*requestedParentId == row->id) {
                return failed(refuse(ErrorCode::Validation, "An asset cannot be its own parent"));
            }
            const auto parentRow = findAsset(db.get(), request.userId, *requestedParentId);
            if (!parentRow) return failed(refuse(ErrorCode::Validation, "Parent folder not found"));
            if (parentRow->id == row->id) return failed(refuse(ErrorCode::Validation, "An asset cannot be its own parent"));
            if (parentRow->contentType != "folder") return failed(refuse(ErrorCode::Validation, "Parent must be a folder"));
            std::set<std::string> seenAnc{parentRow->id};
            std::optional<std::string> curAnc = parentRow->parentId;
            while (curAnc && !curAnc->empty() && *curAnc != request.userId) {
                if (*curAnc == row->id) {
                    return failed(refuse(ErrorCode::Validation, "Cannot move an asset into one of its own descendants"));
                }
                if (!seenAnc.insert(*curAnc).second) break;
                const auto ancRow = findAsset(db.get(), request.userId, *curAnc);
                if (!ancRow) break;
                curAnc = ancRow->parentId;
            }
            nextParentId = parentRow->id;
            if (byDir) {
                // Compute legacy folder chain path.
                std::vector<std::string> segs;
                std::set<std::string> seenPath;
                std::optional<std::string> curF = parentRow->id;
                while (curF && !curF->empty() && *curF != request.userId && seenPath.insert(*curF).second) {
                    if (const auto dref = assetdirs::parseDirectoryId(*curF)) {
                        if (!dref->path.empty()) segs.push_back(dref->path);
                        break;
                    }
                    const auto fRow = findAsset(db.get(), request.userId, *curF);
                    if (!fRow || fRow->contentType != "folder") break;
                    std::string seg = trimmed(fRow->name);
                    for (char& ch : seg) {
                        const auto b = static_cast<unsigned char>(ch);
                        if (b < 0x20 || b == 0x7F || std::string_view("<>:\"/\\|?*").find(ch) != std::string_view::npos) ch = '-';
                    }
                    while (!seg.empty() && (seg.back() == '.' || seg.back() == ' ')) seg.pop_back();
                    if (seg.empty()) seg = "_";
                    segs.push_back(std::move(seg));
                    curF = fRow->parentId;
                }
                std::reverse(segs.begin(), segs.end());
                std::string joined;
                for (const auto& s : segs) joined += joined.empty() ? s : "/" + s;
                targetDirectory = std::move(joined);
            }
        }
    }

    if (auto refusal = fill(*handleStagingPinned, partName, params, request.trusted)) return failed(std::move(*refusal));
    // CPP-15: sync staged file bytes BEFORE publishing.
    if (!handleStagingPinned->syncEntry(partName)) {
        const auto st = handleStagingPinned->statEntry(partName);
        if (st.status == gapfiles::FileFactsStatus::NotFound) {
            return failed(refuse(ErrorCode::NotFound, "the staging file is gone"));
        }
        return failed(refuse(ErrorCode::Internal, "cannot sync staging file before replacement"));
    }
    FileFacts stagedFacts{};
    const auto hashes = hashesOfEntry(*handleStagingPinned, partName, &stagedFacts);
    if (!hashes) return failed(refuse(ErrorCode::NotFound, "the staging file is gone or unreadable"));

    const std::string nextName = requestedName.value_or(row->name);
    const std::string nextContentType =
        requestedContentType ? normalizeContentType(*requestedContentType, nextName) : row->contentType;
    const bool nextFavorite = requestedFavorite.value_or(row->favorite);
    const std::optional<std::string> nextTimelineId = hasTimelineIdParam ? requestedTimelineId : row->timelineId;
    const std::optional<std::string> nextSketchDocumentId =
        hasSketchDocumentIdParam ? requestedSketchDocumentId : row->sketchDocumentId;

    // CPP-26: only change extension when contentType was explicitly supplied AND maps to a different extension.
    const std::string wantedExt = fileExtension(nextContentType);
    const bool extensionChanged =
        requestedContentType.has_value() &&
        lower(currentSplit.extension) != lower(wantedExt) &&
        fileExtension(normalizeContentType("", "x." + currentSplit.extension)) != wantedExt;

    std::string destDir = foreign ? std::string(kImportedDir) : currentSplit.directory;
    if (!foreign && targetDirectory) {
        if (!targetDirectory->empty()) {
            const auto validatedDir = workspaceKey(*targetDirectory);
            if (!validatedDir) return failed(refuse(ErrorCode::Validation, "target directory is outside the workspace or inside .nodetool/"));
            destDir = *validatedDir;
        } else {
            destDir.clear();
        }
    }
    const std::string destExt = extensionChanged
                                    ? wantedExt
                                    : (foreign && currentSplit.extension.empty() ? wantedExt : currentSplit.extension);
    std::string destStem = foreign ? fileStem(nextName, nextContentType) : currentSplit.stem;
    if (!foreign && requestedName) {
        std::string nextStem = fileStem(*requestedName, nextContentType);
        const std::string dotted = "." + lower(destExt);
        if (!destExt.empty() && lower(nextStem).ends_with(dotted) && nextStem.size() > dotted.size()) {
            nextStem.resize(nextStem.size() - dotted.size());
        }
        destStem = std::move(nextStem);
    }
    const bool moves = foreign || extensionChanged || (destDir != currentSplit.directory) || (destStem != currentSplit.stem);

    const bool sameStagingFolder = (handleRootCanon == root);
    std::optional<gapfiles::PinnedDir> replaceStagingPinned;
    if (sameStagingFolder) {
        replaceStagingPinned = handleStagingPinned->duplicate();
    } else {
        replaceStagingPinned = rootDir->openOrCreateRelativeDir(wire::pathFromUtf8(kStagingDir));
    }
    if (!replaceStagingPinned) {
        return failed(refuse(ErrorCode::GrantDenied, "staging directory cannot be opened or created safely without symlinks"));
    }
    const std::string replaceJournalName = handle.handle + ".json";

    // New bytes are a new version: updated_at moves forward even inside one millisecond.
    const std::string updatedAt = nextIsoAfter(row->updatedAt);
    const std::string& resolvedId = row->id;
    const bool commitMarker = hasDocumentMutationsTable(db.get());

    Ordered merged = currentMetadata;
    if (hasMetadataParam) {
        const Ordered incoming = Ordered::parse(params["metadata"].dump(), nullptr, false);
        if (hasExpectedMetadata) {
            Ordered ordered = Ordered::object();
            if (currentMetadata.is_object()) {
                for (const auto& [key, value] : currentMetadata.items()) {
                    if (incoming.contains(key)) ordered[key] = incoming[key];
                }
            }
            for (const auto& [key, value] : incoming.items()) {
                if (!ordered.contains(key)) ordered[key] = value;
            }
            merged = keepOwned(ordered, currentMetadata, true);
        } else {
            if (!merged.is_object()) merged = Ordered::object();
            const Ordered cleanedIncoming = stripServerOwnedKeys(incoming);
            for (const auto& [k, v] : cleanedIncoming.items()) merged[k] = v;
        }
    }
    if (hasTagsParam) {
        if (!merged.is_object()) merged = Ordered::object();
        merged["tags"] = normalizedTags;
    }
    std::optional<double> duration = explicitDuration;
    if (!hasDurationParam) {
        if (const auto metaDur = merged.find("duration"); metaDur != merged.end() && metaDur->is_number()) {
            const double value = metaDur->get<double>();
            if (std::isfinite(value) && value >= 0.0) {
                hasDurationParam = true;
                duration = value;
            }
        }
    }

    std::optional<std::int64_t> livePrevRev;
    std::optional<std::int64_t> liveNextRev;
    std::string liveDocKind;
    bool hasAssetsRevisionCol = false;
    {
        Statement pragma(db.get(), "PRAGMA table_info(nodetool_assets)");
        while (pragma.row()) {
            if (pragma.columnText(1) == "revision") {
                hasAssetsRevisionCol = true;
                break;
            }
        }
    }
    const auto inferAssetLiveKind = [](const std::string& ct, const std::string& nm) -> std::string {
        if (ct == "model/gltf-binary" || ct == "model/gltf+json" ||
            lower(nm).ends_with(".glb") || lower(nm).ends_with(".gltf")) {
            return "model3d";
        }
        if (ct.starts_with("text/") || lower(nm).ends_with(".md") || lower(nm).ends_with(".markdown") ||
            lower(nm).ends_with(".txt")) {
            return "text-document";
        }
        return {};
    };
    if (hasAssetsRevisionCol) {
        Statement revQ(db.get(), "SELECT revision FROM nodetool_assets WHERE id = ? AND user_id = ? LIMIT 1");
        if (revQ.text(resolvedId).text(request.userId).row()) {
            livePrevRev = revQ.columnInt64(0);
            liveNextRev = store::tryNextRevision(*livePrevRev);
        }
        liveDocKind = inferAssetLiveKind(nextContentType, nextName);
        if (liveDocKind.empty() && hasDocumentMutationsTable(db.get())) {
            Statement hkQ(db.get(), "SELECT kind FROM document_undo_entries "
                                    "WHERE kind IN ('model3d', 'text-document') AND document_id = ? LIMIT 1");
            if (hkQ.text(resolvedId).row()) liveDocKind = hkQ.columnText(0);
        }
    }

    const auto commitRow = [&](const std::string& nextWorkspacePath, const FileFacts& placed) -> std::pair<bool, bool> {
        if (hasAssetsRevisionCol && !liveNextRev) {
            return {false, false};
        }
        const std::string metadata = withFingerprint(merged, placed, hashes->partial).dump();
        bool written = false;
        bool changed = false;
        Transaction tx(db.get());
        written = tx.open();
        if (written) {
            const std::string revClause = hasAssetsRevisionCol ? "revision = ?, " : "";
            const std::string sql = hasDurationParam
                ? "UPDATE nodetool_assets SET name = ?, parent_id = ?, favorite = ?, content_type = ?, "
                  "workspace_path = ?, size = ?, duration = ?, metadata = ?, content_hash = ?, " + revClause +
                  "timeline_id = ?, sketch_document_id = ?, updated_at = ? "
                  "WHERE id = ? AND user_id = ? AND project_id = ? AND COALESCE(updated_at, '') = ?"
                : "UPDATE nodetool_assets SET name = ?, parent_id = ?, favorite = ?, content_type = ?, "
                  "workspace_path = ?, size = ?, metadata = ?, content_hash = ?, " + revClause +
                  "timeline_id = ?, sketch_document_id = ?, updated_at = ? "
                  "WHERE id = ? AND user_id = ? AND project_id = ? AND COALESCE(updated_at, '') = ?";
            Statement update(db.get(), sql.c_str());
            update.text(nextName).textOrNull(nextParentId).integer(nextFavorite ? 1 : 0).text(nextContentType)
                .text(nextWorkspacePath).integer(static_cast<std::int64_t>(placed.size));
            if (hasDurationParam) update.realOrNull(duration);
            update.text(metadata).text(hashes->full);
            if (hasAssetsRevisionCol) update.integer(*liveNextRev);
            update.textOrNull(nextTimelineId).textOrNull(nextSketchDocumentId).text(updatedAt)
                .text(resolvedId).text(request.userId).text(row->projectId).text(row->updatedAt);
            written = update.done();
            changed = written && sqlite3_changes(db.get()) > 0;
            if (changed && hasAssetsRevisionCol && !liveDocKind.empty() && livePrevRev && liveNextRev) {
                // CPP-59: record legacy_save revision delta and clear stale undo history on byte replacement.
                Statement hasDeltas(db.get(), "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'document_revision_deltas'");
                if (hasDeltas.row()) {
                    documentlive::appendLegacyRevisionDelta(db.get(), liveDocKind, resolvedId, request.userId,
                                                            *livePrevRev, *liveNextRev, handle.handle, instanceId, updatedAt);
                }
                (void)documentlive::clearUndoHistory(db.get(), liveDocKind, resolvedId);
            }
            if (changed) {
                written = recordAssetOpCommit(db.get(), request.userId, handle.handle, resolvedId, row->projectId,
                                              nextWorkspacePath, updatedAt);
            }
            if (written && changed) written = tx.commit();
        }
        return {written, changed};
    };

    if (moves) {
        if (!destDir.empty() && coversNested(root, declared, destDir)) {
            return failed(refuse(ErrorCode::Validation, "Path '" + destDir + "' is in the folder of another project inside this one"));
        }
        const auto destParentPinned = rootDir->openOrCreateRelativeDir(destDir.empty() ? fs::path() : wire::pathFromUtf8(destDir));
        if (!destParentPinned) {
            return failed(refuse(ErrorCode::Validation, "the destination directory traverses a symlink or cannot be created safely"));
        }

        // CPP-13: capture original file identity + SHA-256 through the pinned handle before publishing.
        std::optional<FileFacts> oldFacts;
        std::string oldSha256;
        if (!foreign && currentParentPinned) {
            FileFacts readOldFacts{};
            if (const auto oldH = hashesOfEntry(*currentParentPinned, oldLeafName, &readOldFacts)) {
                oldFacts = readOldFacts;
                oldSha256 = oldH->full;
            }
        }

        std::set<std::string> taken;
        if (const auto names = destParentPinned->listEntryNames()) {
            for (const auto& entryName : *names) taken.insert(gapfiles::foldPathCaseInsensitive(entryName));
        }
        for (const auto& [k, other] : handles) {
            if (other.handle != handle.handle && other.folder == root && parentDirOf(other.target) == destDir) {
                taken.insert(gapfiles::foldPathCaseInsensitive(wire::pathUtf8(wire::pathFromUtf8(other.target).filename())));
            }
        }
        const std::string suffix = destExt.empty() ? std::string() : "." + destExt;
        std::string claimedRel;
        std::string claimedLeaf;
        FileFacts claimedFacts{};
        Json replaceEntry;
        for (int n = 1; n <= kMaxFileSuffix && claimedRel.empty(); ++n) {
            const std::string fileName = (n == 1 ? destStem : destStem + "-" + std::to_string(n)) + suffix;
            if (taken.contains(gapfiles::foldPathCaseInsensitive(fileName))) continue;
            taken.insert(gapfiles::foldPathCaseInsensitive(fileName));
            const std::string candidateRel = destDir.empty() ? fileName : destDir + "/" + fileName;
            if (projectHasPathOwner(db.get(), request.userId, row->projectId, root, candidateRel)) continue;

            Json entry = {
                {"handle", handle.handle},
                {"opId", handle.handle},
                {"hasCommitMarker", commitMarker},
                {"assetId", resolvedId},
                {"userId", request.userId},
                {"projectId", row->projectId},
                {"folder", wire::pathUtf8(root)},
                {"target", candidateRel},
                {"oldTarget", foreign ? std::string() : *row->workspacePath},
                {"oldSha256", oldSha256},
                {"state", "replacing"},
                {"existedBefore", false},
                {"backup", std::string()},
                {"prevUpdatedAt", row->updatedAt},
                {"nextUpdatedAt", updatedAt},
                {"newSha256", hashes->full},
                {"newPartialHash", hashes->partial},
                {"origSha256", std::string()},
                {"daemon", instanceId},
            };
            if (oldFacts) {
                entry["oldDevice"] = oldFacts->device;
                entry["oldInode"] = oldFacts->inode;
            }
            if (!replaceStagingPinned->writeRelativeDurable(wire::pathFromUtf8(replaceJournalName), entry.dump())) {
                return failed(refuse(ErrorCode::Internal, "cannot write the replacement journal entry"));
            }

            const auto resetJournalBeforePublish = [&]() {
                if (sameStagingFolder) {
                    (void)handleStagingPinned->writeRelativeDurable(wire::pathFromUtf8(handleJournalName),
                                                                    journalOf(handle, instanceId, "staged").dump());
                } else {
                    (void)replaceStagingPinned->unlinkEntry(replaceJournalName);
                }
            };

            const Renamed renamed =
                destParentPinned->renameFromPinnedExclusive(*handleStagingPinned, partName, fileName, refuseRename);
            if (renamed == Renamed::Done) {
                if (!destParentPinned->sync() || !handleStagingPinned->sync()) {
                    const auto placedStat = destParentPinned->statEntry(fileName);
                    bool restored = false;
                    if (placedStat.status == gapfiles::FileFactsStatus::Ok && placedStat.facts.regular) {
                        restored = destParentPinned->unlinkIfIdentityMatches(fileName, placedStat.facts.device,
                                                                             placedStat.facts.inode, hashes->full) ==
                                   gapfiles::DisposeResult::Clean;
                    }
                    if (restored) {
                        if (!sameStagingFolder) (void)replaceStagingPinned->unlinkEntry(replaceJournalName);
                        (void)handleStagingPinned->unlinkEntry(partName);
                        (void)handleStagingPinned->unlinkEntry(handleJournalName);
                    } else {
                        if (!sameStagingFolder) (void)handleStagingPinned->unlinkEntry(handleJournalName);
                        (void)handleStagingPinned->unlinkEntry(partName);
                    }
                    unregisterStaged(handle.handle);
                    handles.erase(found);
                    return failed(refuse(ErrorCode::Internal, "cannot sync destination directory after replacing asset"));
                }
                const auto st = destParentPinned->statEntry(fileName);
                claimedFacts = st.status == gapfiles::FileFactsStatus::Ok ? st.facts : stagedFacts;
                claimedRel = candidateRel;
                claimedLeaf = fileName;
                replaceEntry = std::move(entry);
                break;
            }
            if (renamed == Renamed::Exists) continue;
            if (renamed == Renamed::Refused || renamed == Renamed::Failed) {
                FileFacts copiedFacts{};
                const gapfiles::PlaceResult copyRes =
                    destParentPinned->copyFileExclusive(handle.staging, fileName, &copiedFacts);
                if (copyRes == gapfiles::PlaceResult::Exists) continue;
                if (copyRes == gapfiles::PlaceResult::SyncFailed) {
                    const bool restored =
                        destParentPinned->unlinkIfIdentityMatches(fileName, copiedFacts.device, copiedFacts.inode, hashes->full) ==
                        gapfiles::DisposeResult::Clean;
                    if (restored) {
                        if (!sameStagingFolder) (void)replaceStagingPinned->unlinkEntry(replaceJournalName);
                        (void)handleStagingPinned->unlinkEntry(partName);
                        (void)handleStagingPinned->unlinkEntry(handleJournalName);
                    } else {
                        if (!sameStagingFolder) (void)handleStagingPinned->unlinkEntry(handleJournalName);
                        (void)handleStagingPinned->unlinkEntry(partName);
                    }
                    unregisterStaged(handle.handle);
                    handles.erase(found);
                    return failed(refuse(ErrorCode::Internal, "cannot sync destination directory after copying replacement"));
                }
                if (copyRes != gapfiles::PlaceResult::Done) {
                    const std::string why = gapfiles::lastError();
                    resetJournalBeforePublish();
                    return failed(refuse(ErrorCode::Internal, "cannot publish replacement file: " + why));
                }
                (void)handleStagingPinned->unlinkEntry(partName);
                claimedFacts = copiedFacts;
                claimedRel = candidateRel;
                claimedLeaf = fileName;
                replaceEntry = std::move(entry);
                break;
            }
        }
        if (claimedRel.empty()) {
            if (sameStagingFolder) {
                (void)handleStagingPinned->writeRelativeDurable(wire::pathFromUtf8(handleJournalName),
                                                                journalOf(handle, instanceId, "staged").dump());
            } else {
                (void)replaceStagingPinned->unlinkEntry(replaceJournalName);
            }
            return failed(refuse(ErrorCode::InUse, "no free file name for " + destStem + suffix));
        }

        replaceEntry["state"] = "replaced";
        replaceEntry["device"] = claimedFacts.device;
        replaceEntry["inode"] = claimedFacts.inode;
        replaceEntry["size"] = claimedFacts.size;
        replaceEntry["mtimeMs"] = claimedFacts.mtimeMs;
        (void)replaceStagingPinned->writeRelativeDurable(wire::pathFromUtf8(replaceJournalName), replaceEntry.dump());

        const auto [written, changed] = commitRow(claimedRel, claimedFacts);
        if (!written || !changed) {
            const bool restored = destParentPinned->unlinkIfIdentityMatches(claimedLeaf, claimedFacts.device,
                                                                            claimedFacts.inode, hashes->full) ==
                                  gapfiles::DisposeResult::Clean;
            if (restored) {
                if (!sameStagingFolder) (void)replaceStagingPinned->unlinkEntry(replaceJournalName);
                (void)handleStagingPinned->unlinkEntry(partName);
                (void)handleStagingPinned->unlinkEntry(handleJournalName);
            } else {
                if (!sameStagingFolder) (void)handleStagingPinned->unlinkEntry(handleJournalName);
                (void)handleStagingPinned->unlinkEntry(partName);
            }
            unregisterStaged(handle.handle);
            handles.erase(found);
            if (!written) return failed(refuse(ErrorCode::Internal, "the asset row was not written"));
            return failed(refuse(ErrorCode::Conflict, "Asset changed. Reload it and try again."));
        }

        // CPP-13: committed — verify old source still matches original identity & hash and is unreferenced before unlink.
        bool keepDeferredJournal = false;
        if (!foreign && *row->workspacePath != claimedRel && currentParentPinned && oldFacts && !oldSha256.empty()) {
            if (!projectHasPathOwner(db.get(), request.userId, row->projectId, root, *row->workspacePath)) {
                const auto disposed =
                    currentParentPinned->unlinkIfIdentityMatches(oldLeafName, oldFacts->device, oldFacts->inode, oldSha256);
                if (disposed == gapfiles::DisposeResult::Busy || disposed == gapfiles::DisposeResult::Failed) {
                    keepDeferredJournal = true;
                }
            }
        }
        deleteDerivedFiles(assetsDir, request.userId, resolvedId, nextContentType, false);
        (void)handleStagingPinned->unlinkEntry(partName);
        if (!sameStagingFolder) (void)handleStagingPinned->unlinkEntry(handleJournalName);
        const std::string mutationId = handle.handle;
        if (!keepDeferredJournal) {
            (void)replaceStagingPinned->unlinkEntry(replaceJournalName);
            deleteAssetOpCommit(db.get(), request.userId, mutationId);
        }
        unregisterStaged(mutationId);
        handles.erase(found);
        GapOutcome out = assetOutcome(resolvedId, row->projectId, wire::Change::Updated, updatedAt, request.userId);
        if (hasAssetsRevisionCol && !liveDocKind.empty() && livePrevRev && liveNextRev) {
            wire::ChangeEvent docEv;
            docEv.kind = liveDocKind;
            docEv.id = resolvedId;
            docEv.projectId = store::answeredProject(request.userId, row->projectId);
            docEv.change = wire::Change::Updated;
            docEv.revision = wire::Revision{updatedAt, std::nullopt, *liveNextRev};
            docEv.writerInstance = instanceId;
            docEv.ownerId = request.userId;
            docEv.baseRev = *livePrevRev;
            docEv.mutationId = mutationId;
            docEv.deltaOmitted = true;
            docEv.transitionType = "legacy_save";
            out.events.push_back(std::move(docEv));
        }
        return out;
    }

    // In-place replacement (CPP-3, FS-14): pin destination parent once and retain it through
    // backup, identity verification, replacement, and rollback.
    if (!currentParentPinned) {
        currentParentPinned =
            rootDir->openOrCreateRelativeDir(currentSplit.directory.empty() ? fs::path() : wire::pathFromUtf8(currentSplit.directory));
        if (!currentParentPinned) {
            return failed(refuse(ErrorCode::Validation, "the asset path traverses a symlink or leaves the project folder"));
        }
    }
    const auto beforeStat = currentParentPinned->statEntry(oldLeafName);
    if (beforeStat.status == gapfiles::FileFactsStatus::Error ||
        (beforeStat.status == gapfiles::FileFactsStatus::Ok && !beforeStat.facts.regular)) {
        return failed(refuse(ErrorCode::Validation, "the asset path is not a regular file inside the project folder"));
    }
    const bool existedBefore = (beforeStat.status == gapfiles::FileFactsStatus::Ok);
    const std::optional<FileFacts> beforeFacts = existedBefore ? std::optional<FileFacts>(beforeStat.facts) : std::nullopt;
    std::optional<Hashes> beforeHashes;
    if (existedBefore) {
        FileFacts readFacts{};
        beforeHashes = hashesOfEntry(*currentParentPinned, oldLeafName, &readFacts);
        if (!beforeHashes || readFacts.device != beforeFacts->device || readFacts.inode != beforeFacts->inode) {
            return failed(refuse(ErrorCode::Internal, "cannot read existing asset file before replacement"));
        }
    }

    const std::string backupName = handle.handle + ".bak";
    if (existedBefore && !currentParentPinned->copyRegularEntryToFile(oldLeafName, *replaceStagingPinned, backupName)) {
        return failed(refuse(ErrorCode::Internal, "cannot back up existing asset file: " + gapfiles::lastError()));
    }

    Json replaceEntry = {
        {"handle", handle.handle},
        {"opId", handle.handle},
        {"hasCommitMarker", commitMarker},
        {"assetId", resolvedId},
        {"userId", request.userId},
        {"projectId", row->projectId},
        {"folder", wire::pathUtf8(root)},
        {"target", *row->workspacePath},
        {"state", "replacing"},
        {"existedBefore", existedBefore},
        {"backup", existedBefore ? backupName : std::string()},
        {"prevUpdatedAt", row->updatedAt},
        {"nextUpdatedAt", updatedAt},
        {"newSha256", hashes->full},
        {"newPartialHash", hashes->partial},
        {"origSha256", beforeHashes ? beforeHashes->full : std::string()},
        {"daemon", instanceId},
    };
    if (!replaceStagingPinned->writeRelativeDurable(wire::pathFromUtf8(replaceJournalName), replaceEntry.dump())) {
        if (existedBefore) (void)replaceStagingPinned->unlinkEntry(backupName);
        return failed(refuse(ErrorCode::Internal, "cannot write the replacement journal entry"));
    }

    const auto rollbackTarget = [&](const std::optional<FileFacts>& placedOpt) -> bool {
        FileFacts curFacts{};
        const auto curH = hashesOfEntry(*currentParentPinned, oldLeafName, &curFacts);
        if (!curH) return false;
        if (existedBefore && beforeHashes && curH->full == beforeHashes->full) return true;
        const bool identityOk = !placedOpt || (curFacts.device == placedOpt->device && curFacts.inode == placedOpt->inode);
        if (curH->full != hashes->full || !identityOk) return false;
        if (existedBefore) return replaceStagingPinned->copyRegularEntryToFile(backupName, *currentParentPinned, oldLeafName);
        return currentParentPinned->unlinkIfIdentityMatches(oldLeafName, curFacts.device, curFacts.inode, hashes->full) ==
               gapfiles::DisposeResult::Clean;
    };

    // CPP-3: verify original file identity immediately before replacing in the pinned parent.
    if (existedBefore) {
        const auto recheck = currentParentPinned->statEntry(oldLeafName);
        if (recheck.status != gapfiles::FileFactsStatus::Ok || !recheck.facts.regular ||
            recheck.facts.device != beforeFacts->device || recheck.facts.inode != beforeFacts->inode) {
            (void)replaceStagingPinned->unlinkEntry(backupName);
            if (sameStagingFolder) {
                (void)handleStagingPinned->writeRelativeDurable(wire::pathFromUtf8(handleJournalName),
                                                                journalOf(handle, instanceId, "staged").dump());
            } else {
                (void)replaceStagingPinned->unlinkEntry(replaceJournalName);
            }
            return failed(refuse(ErrorCode::Conflict, "the target file changed before replacement"));
        }
    }

    bool crossDevice = false;
    gapfiles::PlaceResult replacedRes =
        currentParentPinned->moveFromPinnedReplace(*handleStagingPinned, partName, oldLeafName, &crossDevice);
    if (replacedRes == gapfiles::PlaceResult::Failed && crossDevice) {
        // CPP-14: copy fallback returns PlaceResult distinguishing SyncFailed from Failed.
        replacedRes = currentParentPinned->copyFileReplace(handle.staging, oldLeafName);
    }
    if (replacedRes == gapfiles::PlaceResult::SyncFailed) {
        const auto afterStat = currentParentPinned->statEntry(oldLeafName);
        const auto placedOpt = afterStat.status == gapfiles::FileFactsStatus::Ok
                                   ? std::optional<FileFacts>(afterStat.facts)
                                   : std::nullopt;
        const bool restored = rollbackTarget(placedOpt);
        if (restored) {
            if (existedBefore) (void)replaceStagingPinned->unlinkEntry(backupName);
            if (!sameStagingFolder) (void)replaceStagingPinned->unlinkEntry(replaceJournalName);
            (void)handleStagingPinned->unlinkEntry(partName);
            (void)handleStagingPinned->unlinkEntry(handleJournalName);
        } else {
            if (!sameStagingFolder) (void)handleStagingPinned->unlinkEntry(handleJournalName);
            (void)handleStagingPinned->unlinkEntry(partName);
        }
        unregisterStaged(handle.handle);
        handles.erase(found);
        return failed(refuse(ErrorCode::Internal, "cannot sync directory after replacing the file"));
    }
    if (replacedRes != gapfiles::PlaceResult::Done) {
        const std::string why = gapfiles::lastError();
        if (existedBefore) (void)replaceStagingPinned->unlinkEntry(backupName);
        if (sameStagingFolder) {
            (void)handleStagingPinned->writeRelativeDurable(wire::pathFromUtf8(handleJournalName),
                                                            journalOf(handle, instanceId, "staged").dump());
        } else {
            (void)replaceStagingPinned->unlinkEntry(replaceJournalName);
        }
        return failed(refuse(ErrorCode::Internal, "cannot replace the file: " + why));
    }

    const auto afterStat = currentParentPinned->statEntry(oldLeafName);
    const std::optional<FileFacts> placedOpt = afterStat.status == gapfiles::FileFactsStatus::Ok
                                                   ? std::optional<FileFacts>(afterStat.facts)
                                                   : std::nullopt;
    const FileFacts placed = placedOpt.value_or(stagedFacts);
    replaceEntry["state"] = "replaced";
    replaceEntry["device"] = placed.device;
    replaceEntry["inode"] = placed.inode;
    replaceEntry["size"] = placed.size;
    replaceEntry["mtimeMs"] = placed.mtimeMs;
    (void)replaceStagingPinned->writeRelativeDurable(wire::pathFromUtf8(replaceJournalName), replaceEntry.dump());

    const auto [written, changed] = commitRow(*row->workspacePath, placed);
    if (!written || !changed) {
        const bool restored = rollbackTarget(placedOpt);
        if (restored) {
            if (existedBefore) (void)replaceStagingPinned->unlinkEntry(backupName);
            if (!sameStagingFolder) (void)replaceStagingPinned->unlinkEntry(replaceJournalName);
            (void)handleStagingPinned->unlinkEntry(partName);
            (void)handleStagingPinned->unlinkEntry(handleJournalName);
        } else {
            if (!sameStagingFolder) (void)handleStagingPinned->unlinkEntry(handleJournalName);
            (void)handleStagingPinned->unlinkEntry(partName);
        }
        unregisterStaged(handle.handle);
        handles.erase(found);
        if (!written) return failed(refuse(ErrorCode::Internal, "the asset row was not written"));
        return failed(refuse(ErrorCode::Conflict, "Asset changed. Reload it and try again."));
    }
    deleteDerivedFiles(assetsDir, request.userId, resolvedId, nextContentType, false);
    if (existedBefore) (void)replaceStagingPinned->unlinkEntry(backupName);
    if (!sameStagingFolder) (void)replaceStagingPinned->unlinkEntry(replaceJournalName);
    (void)handleStagingPinned->unlinkEntry(partName);
    (void)handleStagingPinned->unlinkEntry(handleJournalName);
    const std::string mutationId = handle.handle;
    deleteAssetOpCommit(db.get(), request.userId, mutationId);
    unregisterStaged(mutationId);
    handles.erase(found);
    GapOutcome out = assetOutcome(resolvedId, row->projectId, wire::Change::Updated, updatedAt, request.userId);
    if (hasAssetsRevisionCol && !liveDocKind.empty() && livePrevRev && liveNextRev) {
        wire::ChangeEvent docEv;
        docEv.kind = liveDocKind;
        docEv.id = resolvedId;
        docEv.projectId = store::answeredProject(request.userId, row->projectId);
        docEv.change = wire::Change::Updated;
        docEv.revision = wire::Revision{updatedAt, std::nullopt, *liveNextRev};
        docEv.writerInstance = instanceId;
        docEv.ownerId = request.userId;
        docEv.baseRev = *livePrevRev;
        docEv.mutationId = mutationId;
        docEv.deltaOmitted = true;
        docEv.transitionType = "legacy_save";
        out.events.push_back(std::move(docEv));
    }
    return out;
}

namespace {

bool isSkippedDirectoryName(std::string_view name) noexcept {
    return name.empty() || name.front() == '.' || name == "node_modules";
}

bool isIndexedMediaType(std::string_view contentType) noexcept {
    return contentType.starts_with("image/") || contentType.starts_with("video/") ||
           contentType.starts_with("audio/") || contentType.starts_with("model/");
}

std::string fileNameOf(const std::string& rel) {
    const std::size_t slash = rel.rfind('/');
    return slash == std::string::npos ? rel : rel.substr(slash + 1);
}

bool isOfflineMetadata(const Ordered& meta) {
    if (!meta.is_object()) return false;
    const auto it = meta.find("workspace_offline");
    return it != meta.end() && it->is_boolean() && it->get<bool>();
}

std::optional<std::int64_t> recordedSizeOf(const Ordered& meta) {
    if (!meta.is_object()) return std::nullopt;
    const auto it = meta.find("workspace_size");
    if (it == meta.end()) return std::nullopt;
    return parseNonNegativeInt64(*it);
}

std::optional<double> recordedMtimeOf(const Ordered& meta) {
    if (!meta.is_object()) return std::nullopt;
    if (const auto it = meta.find("workspace_mtime"); it != meta.end() && it->is_number()) {
        return it->get<double>();
    }
    if (const auto pf = meta.find("project_file"); pf != meta.end() && pf->is_object()) {
        if (const auto m = pf->find("mtime_ms"); m != pf->end() && m->is_number()) {
            return m->get<double>();
        }
    }
    return std::nullopt;
}

std::optional<std::string> recordedHashOf(const Ordered& meta) {
    if (!meta.is_object()) return std::nullopt;
    const auto it = meta.find("workspace_hash");
    if (it == meta.end() || !it->is_string()) return std::nullopt;
    const std::string val = it->get<std::string>();
    return val.empty() ? std::nullopt : std::optional<std::string>(val);
}

bool isAssetUnreferenced(sqlite3* db, const std::string& userId, const std::string& id) {
    try {
        (void)assetmanage::requireAssetsUnreferenced(db, userId, {id});
        return true;
    } catch (const store::Refusal&) {
        return false;
    }
}

bool deleteTextDocumentVersionsIfPresent(sqlite3* db, const std::string& assetId) {
    Statement hasTable(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'text_document_versions'");
    const bool present = hasTable.row();
    if (hasTable.failed()) return false;
    if (!present) return true;
    Statement del(db, "DELETE FROM text_document_versions WHERE asset_id = ?");
    return del.text(assetId).done();
}

// CPP-129: matches asset_manage.cpp::Write::deleteAssetRowInTx self-owned live history cleanup.
bool deleteSelfOwnedLiveHistoryInTx(sqlite3* db, const std::string& assetId, bool& prunedUndoOut,
                                    std::unordered_set<std::string>* removedBlobHashesOut = nullptr) {
    prunedUndoOut = false;
    for (const char* histTable : {"document_undo_entries", "document_revision_deltas", "document_mutations"}) {
        Statement hasTable(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?");
        const bool present = hasTable.text(histTable).row();
        if (hasTable.failed()) return false;
        if (!present) continue;
        if (removedBlobHashesOut != nullptr && std::string_view(histTable) == "document_undo_entries") {
            Statement q(db, "SELECT kind, payload_format, forward_payload, inverse_payload "
                            "FROM document_undo_entries "
                            "WHERE kind IN ('model3d', 'text-document') AND document_id = ?");
            q.text(assetId);
            while (q.row()) {
                documentlive::collectUndoRowBlobHashes(q.columnText(0), q.columnText(1),
                                                       q.columnText(2), q.columnText(3),
                                                       nullptr, *removedBlobHashesOut);
            }
            if (q.failed()) return false;
        }
        const std::string delSql = std::string("DELETE FROM ") + histTable +
                                   " WHERE kind IN ('model3d', 'text-document') AND document_id = ?";
        Statement del(db, delSql.c_str());
        if (!del.text(assetId).done()) return false;
        if (std::string_view(histTable) == "document_undo_entries" && sqlite3_changes(db) > 0) {
            prunedUndoOut = true;
        }
    }
    return true;
}

void collectPendingTransferPlacements(sqlite3* db, const std::string& userId, const std::string& canonicalProjectId,
                                      std::set<std::string>& outPaths) {
    Statement hasTable(db, "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'transfer_placements'");
    if (!hasTable.row()) {
        if (hasTable.failed()) throw refuse(ErrorCode::Internal, std::string("failed to inspect transfer_placements: ") + sqlite3_errmsg(db));
        return;
    }
    std::vector<std::string> projVals;
    const std::string projClause = store::projectCondition("project_id", userId, canonicalProjectId, projVals);
    const std::string sql =
        "SELECT path FROM transfer_placements WHERE user_id = ? AND " + projClause + " AND path IS NOT NULL AND path != ''";
    Statement q(db, sql.c_str());
    q.text(userId);
    for (const auto& v : projVals) q.text(v);
    while (q.row()) {
        const std::string p = q.columnText(0);
        if (!p.empty()) outPaths.insert(p);
    }
    if (q.failed()) throw refuse(ErrorCode::Internal, std::string("failed to read transfer_placements: ") + sqlite3_errmsg(db));
}

void collectJournalInFluxPaths(const fs::path& root, std::set<std::string>& outPaths) {
    const auto rootDir = gapfiles::PinnedDir::openNoFollow(root);
    const auto stagingDir = rootDir ? rootDir->openRelativeDir(wire::pathFromUtf8(kStagingDir)) : std::nullopt;
    if (!stagingDir) return;
    const auto names = stagingDir->listEntryNames();
    if (!names) return;
    for (const auto& name : *names) {
        if (name.size() <= 5 || !name.ends_with(".json")) continue;
        const auto text = stagingDir->readRegularFile(name, std::size_t{1024} * std::size_t{1024});
        if (!text) continue;
        const Json entry = Json::parse(*text, nullptr, false);
        if (!entry.is_object()) continue;
        if (const std::string t = stringOf(entry, "target"); !t.empty()) outPaths.insert(t);
        if (const std::string o = stringOf(entry, "oldTarget"); !o.empty()) outPaths.insert(o);
        if (entry.contains("entries") && entry["entries"].is_array()) {
            for (const auto& item : entry["entries"]) {
                if (const std::string t = stringOf(item, "target"); !t.empty()) outPaths.insert(t);
            }
        }
    }
}

struct DiscoveredFile {
    std::string rel;
    fs::path realPath;
    FileFacts facts{};
};

void walkProjectFiles(const fs::path& root, const std::set<std::string>& declared,
                      std::map<std::string, DiscoveredFile>& discovered, int& errors) {
    std::vector<std::pair<fs::path, std::string>> stack;
    stack.emplace_back(root, std::string());
    while (!stack.empty()) {
        auto [dirPath, relDir] = std::move(stack.back());
        stack.pop_back();
        std::error_code dirEc;
        fs::directory_iterator it(dirPath, dirEc);
        if (dirEc) {
            ++errors;
            continue;
        }
        for (; it != fs::directory_iterator(); it.increment(dirEc)) {
            if (dirEc) {
                ++errors;
                break;
            }
            const fs::path entryPath = it->path();
            const std::string entryName = wire::pathUtf8(entryPath.filename());
            if (entryName.empty() || entryName.front() == '.') continue;
            const std::string rel = relDir.empty() ? entryName : relDir + "/" + entryName;
            std::error_code stEc;
            const fs::file_status st = fs::symlink_status(entryPath, stEc);
            if (stEc) {
                ++errors;
                continue;
            }
            if (fs::is_symlink(st)) continue;
            if (fs::is_directory(st)) {
                if (isSkippedDirectoryName(entryName)) continue;
                if (isNestedDir(root, declared, rel)) continue;
                std::error_code canEc;
                const fs::path realDir = fs::canonical(entryPath, canEc);
                if (canEc) {
                    ++errors;
                    continue;
                }
                const fs::path relCheck = realDir.lexically_relative(root);
                if (relCheck.empty() || relCheck == "." || *relCheck.begin() == "..") continue;
                stack.emplace_back(realDir, rel);
                continue;
            }
            if (!fs::is_regular_file(st)) continue;
            const InsideResult inside = fileInsideChecked(root, entryPath);
            if (inside.status == InsideStatus::Error) {
                ++errors;
                continue;
            }
            if (inside.status != InsideStatus::Ok) continue;
            const gapfiles::FileFactsResult factRes = gapfiles::factsOfChecked(inside.path);
            if (factRes.status == gapfiles::FileFactsStatus::Error) {
                ++errors;
                continue;
            }
            if (factRes.status != gapfiles::FileFactsStatus::Ok || !factRes.facts.regular) continue;
            discovered.emplace(rel, DiscoveredFile{rel, inside.path, factRes.facts});
        }
    }
}

} // namespace

// assets.rescan: reconcile indexed project asset rows against the files on disk,
// updating size/fingerprint when files changed in place and optionally pruning missing rows.
// When `reconcile: true` (assets.unified.v1, Q2), performs full folder reconciliation:
// new-file discovery, hash-matched move/rename preservation, and workspace_offline marking.
GapOutcome GapStore::Shared::rescanAssets(const GapRequest& request) {
    const Json& params = request.params;
    const std::string projectId = stringOf(params, "projectId");
    if (projectId.empty()) return failed(refuse(ErrorCode::Validation, "assets.rescan needs a projectId"));
    if (!Limit::of(params).covers(request.userId, projectId)) return failed(outsideScope("Project " + projectId));
    const auto folder = folderOf(db.get(), request.userId, projectId);
    if (!folder) return failed(refuse(ErrorCode::NotFound, "This project has no folder on this computer."));
    const bool pruneMissing = params.contains("pruneMissing") && params["pruneMissing"].is_boolean() && params["pruneMissing"].get<bool>();
    bool reconcile = false;
    if (const auto it = params.find("reconcile"); it != params.end()) {
        if (!it->is_boolean()) return failed(refuse(ErrorCode::Validation, "reconcile must be a boolean"));
        reconcile = it->get<bool>();
    }

    // Lock ordering (Q5 / Rule 16): acquire FolderLockSet BEFORE touching project files or SQLite BEGIN IMMEDIATE.
    gapnames::FolderLockSet folderLocks;
    if (!folderLocks.acquire(database, {{request.userId, folder->projectId}})) {
        return failed(refuse(ErrorCode::Busy, "the folder lock of project " + folder->projectId + " was not taken"));
    }

    const bool isPersonal = folder->projectId == "personal:" + request.userId;

    struct Entry {
        std::string id;
        std::string projectId;
        std::string name;
        std::string contentType;
        std::string workspacePath;
        std::int64_t size = 0;
        std::string metadata;
        std::optional<std::string> contentHash;
        std::string updatedAt;
    };
    std::vector<Entry> rows;
    {
        Statement q(db.get(),
                    isPersonal
                        ? "SELECT id, project_id, name, content_type, workspace_path, COALESCE(size, 0), "
                          "COALESCE(metadata, '{}'), content_hash, COALESCE(updated_at, '') "
                          "FROM nodetool_assets WHERE user_id = ? AND (project_id = ? OR project_id = 'default') "
                          "AND workspace_path IS NOT NULL AND content_type != 'folder'"
                        : "SELECT id, project_id, name, content_type, workspace_path, COALESCE(size, 0), "
                          "COALESCE(metadata, '{}'), content_hash, COALESCE(updated_at, '') "
                          "FROM nodetool_assets WHERE user_id = ? AND project_id = ? "
                          "AND workspace_path IS NOT NULL AND content_type != 'folder'");
        q.text(request.userId).text(folder->projectId);
        while (q.row()) {
            Entry e;
            e.id = q.columnText(0);
            e.projectId = q.columnText(1);
            e.name = q.columnText(2);
            e.contentType = q.columnText(3);
            e.workspacePath = q.columnText(4);
            try { e.size = std::stoll(q.columnText(5)); } catch (...) { e.size = 0; }
            e.metadata = q.columnText(6);
            e.contentHash = q.column(7);
            e.updatedAt = q.columnText(8);
            if (!e.id.empty() && !e.workspacePath.empty()) rows.push_back(std::move(e));
        }
        if (q.failed()) return failed(refuse(ErrorCode::Internal, std::string("failed to read project assets: ") + sqlite3_errmsg(db.get())));
    }

    // CPP-19: pending transfer placements are in-flux on both v1 and reconcile modes.
    std::set<std::string> pendingPlacements;
    collectPendingTransferPlacements(db.get(), request.userId, folder->projectId, pendingPlacements);

    // Default v1 behavior (`reconcile: false`): 100% backward-compatible with v1 callers.
    if (!reconcile) {
        int updated = 0;
        int missing = 0;
        int pruned = 0;
        int errors = 0;
        GapOutcome out;
        std::vector<std::pair<std::string, std::string>> derivedToClean;
        const auto recordMissing = [&](const Entry& entry) -> std::optional<Refusal> {
            ++missing;
            if (!pruneMissing) return std::nullopt;
            const Ordered meta = metadataOf(entry.metadata);
            if (isSystemEntityMetadata(meta)) return std::nullopt;
            if (!isAssetUnreferenced(db.get(), request.userId, entry.id)) return std::nullopt;
            Transaction tx(db.get());
            if (!tx.open()) return refuse(ErrorCode::Busy, "the database is busy");
            std::set<std::string> livePlacements;
            collectPendingTransferPlacements(db.get(), request.userId, folder->projectId, livePlacements);
            if (livePlacements.contains(entry.workspacePath)) return std::nullopt;
            if (!deleteTextDocumentVersionsIfPresent(db.get(), entry.id)) {
                return refuse(ErrorCode::Internal, std::string("failed to delete text versions: ") + sqlite3_errmsg(db.get()));
            }
            bool prunedUndo = false;
            std::unordered_set<std::string> prunedBlobHashes;
            if (!deleteSelfOwnedLiveHistoryInTx(db.get(), entry.id, prunedUndo, &prunedBlobHashes)) {
                return refuse(ErrorCode::Internal, std::string("failed to delete asset live history: ") + sqlite3_errmsg(db.get()));
            }
            Statement del(db.get(), "DELETE FROM nodetool_assets WHERE id = ? AND user_id = ?");
            if (!del.text(entry.id).text(request.userId).done()) {
                return refuse(ErrorCode::Internal, std::string("failed to prune missing asset: ") + sqlite3_errmsg(db.get()));
            }
            const bool deleted = sqlite3_changes(db.get()) > 0;
            if (!tx.commit()) return refuse(ErrorCode::Internal, "the prune transaction could not commit");
            if (deleted) {
                ++pruned;
                if (prunedUndo && !prunedBlobHashes.empty()) {
                    (void)documentlive::sweepUnreferencedUndoBlobs(db.get(), database, request.userId,
                                                                     folder->projectId, false, prunedBlobHashes);
                }
                derivedToClean.emplace_back(entry.id, entry.contentType);
                out.events.push_back(eventOf("asset", entry.id, folder->projectId, wire::Change::Deleted, nowIso(), request.userId));
            }
            return std::nullopt;
        };
        for (const auto& entry : rows) {
            if (pendingPlacements.contains(entry.workspacePath)) continue;
            const auto stored = pathUnder(folder->folder, entry.workspacePath);
            if (!stored) {
                ++errors;
                continue;
            }
            // FS-15 / CPP-20: distinguish confirmed absence (ENOENT/ENOTDIR) from permission, I/O,
            // ELOOP, or symlink/non-regular errors so pruneMissing never deletes rows on
            // indeterminate filesystem errors.
            const InsideResult checked = fileInsideChecked(folder->folder, *stored);
            if (checked.status == InsideStatus::Error || checked.status == InsideStatus::Outside) {
                ++errors;
                continue;
            }
            if (checked.status == InsideStatus::NotFound) {
                if (auto err = recordMissing(entry)) return failed(std::move(*err));
                continue;
            }
            const gapfiles::FileFactsResult factRes = gapfiles::factsOfChecked(checked.path);
            if (factRes.status == gapfiles::FileFactsStatus::NotFound) {
                if (auto err = recordMissing(entry)) return failed(std::move(*err));
                continue;
            }
            if (factRes.status != gapfiles::FileFactsStatus::Ok || !factRes.facts.regular) {
                ++errors;
                continue;
            }
            const FileFacts& facts = factRes.facts;
            const Ordered meta = metadataOf(entry.metadata);
            const std::optional<double> storedMtime = recordedMtimeOf(meta);
            if (static_cast<std::int64_t>(facts.size) == entry.size && storedMtime && *storedMtime == facts.mtimeMs) continue;
            const auto hashes = hashesOf(checked.path, facts.size);
            if (!hashes) continue;
            const std::string nextMeta = withFingerprint(meta, facts, hashes->partial).dump();
            const std::string updatedAt = nextIsoAfter(entry.updatedAt);
            Statement up(db.get(), "UPDATE nodetool_assets SET size = ?, metadata = ?, content_hash = NULL, updated_at = ? "
                                   "WHERE id = ? AND user_id = ?");
            if (!up.integer(static_cast<std::int64_t>(facts.size)).text(nextMeta).text(updatedAt).text(entry.id).text(request.userId).done()) {
                return failed(refuse(ErrorCode::Internal, std::string("failed to update asset fingerprint: ") + sqlite3_errmsg(db.get())));
            }
            if (sqlite3_changes(db.get()) > 0) {
                ++updated;
                out.events.push_back(eventOf("asset", entry.id, folder->projectId, wire::Change::Updated, updatedAt, request.userId));
            }
        }
        for (const auto& [did, dtype] : derivedToClean) {
            deleteDerivedFiles(assetsDir, request.userId, did, dtype, false);
        }
        out.result = {{"updated", updated}, {"missing", missing}, {"pruned", pruned}, {"errors", errors}, {"total", static_cast<int>(rows.size())}};
        return out;
    }

    // Full reconciliation mode (`reconcile: true`, Q2).
    std::error_code ec;
    const fs::path root = fs::canonical(folder->folder, ec);
    if (ec || !fs::is_directory(root, ec)) {
        return failed(refuse(ErrorCode::NotFound, "This project has no folder on this computer."));
    }
    const std::set<std::string> declared = declaredNested(db.get(), request.userId, root);

    // Collect in-flux/reserved paths (active staged handles, unresolved journals, pending transfer_placements,
    // unfinished legacy moves, collect reservations) so reconciliation never double-indexes or prunes them.
    std::set<std::string> inFluxPaths = pendingPlacements;
    for (const auto& [k, handle] : handles) {
        if (handle.folder == root && !handle.target.empty()) inFluxPaths.insert(handle.target);
    }
    collectJournalInFluxPaths(root, inFluxPaths);
    {
        Statement q(db.get(),
                    isPersonal
                        ? "SELECT metadata, COALESCE(external_path, '') FROM nodetool_assets WHERE user_id = ? "
                          "AND (project_id = ? OR project_id = 'default') AND metadata IS NOT NULL"
                        : "SELECT metadata, COALESCE(external_path, '') FROM nodetool_assets WHERE user_id = ? "
                          "AND project_id = ? AND metadata IS NOT NULL");
        q.text(request.userId).text(folder->projectId);
        while (q.row()) {
            const Ordered meta = metadataOf(q.column(0));
            if (!meta.is_object()) continue;
            // CARBON-ASSET-CPP-7: restrict reservation extraction to the matching asset kind.
            const bool isExternal = !q.columnText(1).empty();
            if (const auto it = meta.find("workspace_move_target");
                !isExternal && it != meta.end() && it->is_string() && !it->get_ref<const std::string&>().empty()) {
                inFluxPaths.insert(it->get<std::string>());
            }
            if (const auto it = meta.find("collect_path");
                isExternal && it != meta.end() && it->is_string() && !it->get_ref<const std::string&>().empty()) {
                inFluxPaths.insert(it->get<std::string>());
            }
        }
        if (q.failed()) return failed(refuse(ErrorCode::Internal, std::string("failed to read in-flux reservations: ") + sqlite3_errmsg(db.get())));
    }

    int errors = 0;
    std::map<std::string, DiscoveredFile> discovered;
    walkProjectFiles(root, declared, discovered, errors);

    std::map<std::string, std::optional<std::string>> partialCache;
    std::map<std::string, std::optional<std::string>> fullCache;
    const auto getPartialHash = [&](const DiscoveredFile& file) -> std::optional<std::string> {
        if (const auto it = partialCache.find(file.rel); it != partialCache.end()) return it->second;
        const auto h = partialHashOf(file.realPath, file.facts.size);
        partialCache.emplace(file.rel, h);
        return h;
    };
    const auto getFullHash = [&](const DiscoveredFile& file) -> std::optional<std::string> {
        if (const auto it = fullCache.find(file.rel); it != fullCache.end()) return it->second;
        const auto h = hashesOf(file.realPath, file.facts.size);
        std::optional<std::string> full;
        if (h) {
            full = h->full;
            partialCache.try_emplace(file.rel, h->partial);
        }
        fullCache.emplace(file.rel, full);
        return full;
    };

    struct PlannedUpdate {
        std::string id;
        std::string contentType;
        std::string name;
        std::string workspacePath;
        std::int64_t size = 0;
        std::string metadataJson;
        bool clearContentHash = false;
        std::string updatedAt;
        bool invalidateDerived = false;
        bool isMove = false;
        bool isOnline = false;
        bool isContentChange = false;
    };
    struct PlannedOffline {
        std::string id;
        std::string workspacePath;
        std::string metadataJson;
        std::string updatedAt;
    };
    struct PlannedPrune {
        std::string id;
        std::string workspacePath;
        std::string contentType;
    };
    struct PlannedCreate {
        std::string id;
        std::string name;
        std::string contentType;
        std::string workspacePath;
        std::int64_t size = 0;
        std::string metadataJson;
        std::string createdAt;
    };

    std::vector<PlannedUpdate> plannedUpdates;
    std::vector<PlannedOffline> plannedOfflines;
    std::vector<PlannedPrune> plannedPrunes;
    std::vector<PlannedCreate> plannedCreates;
    std::set<std::string> indexedPaths;
    std::vector<const Entry*> missingRows;
    // Live indexed files by (size, partialHash) -> recorded full content_hash (empty if unknown)
    // for CPP-23 copy-then-delete grace matching with CPP-24 full-hash discrimination.
    std::map<std::pair<std::uint64_t, std::string>, std::vector<std::string>> liveIndexedFingerprints;

    // Step (b) pass 1: compare existing workspace_path rows against discovered files.
    for (const auto& entry : rows) {
        if (inFluxPaths.contains(entry.workspacePath)) continue;
        if (indexedPaths.contains(entry.workspacePath)) continue;

        std::optional<DiscoveredFile> presentFile;
        if (const auto it = discovered.find(entry.workspacePath); it != discovered.end()) {
            presentFile = it->second;
        } else if (holdsNested(root, declared, entry.workspacePath)) {
            // CPP-20: nested foreign project boundary is protected; never prune as missing.
            Ordered meta = metadataOf(entry.metadata);
            if (!meta.is_object()) meta = Ordered::object();
            if (!pruneMissing && !isOfflineMetadata(meta)) {
                meta["workspace_offline"] = true;
                plannedOfflines.push_back(PlannedOffline{entry.id, entry.workspacePath, meta.dump(), nextIsoAfter(entry.updatedAt)});
            } else {
                ++errors;
            }
            continue;
        } else {
            const auto stored = pathUnder(folder->folder, entry.workspacePath);
            if (!stored) {
                ++errors;
                continue;
            }
            const InsideResult checked = fileInsideChecked(root, *stored);
            // CPP-20: restrict missingRows strictly to confirmed NotFound; unsafe/symlink/non-regular/error
            // paths are recorded as errors and protected from pruning.
            if (checked.status == InsideStatus::Error || checked.status == InsideStatus::Outside) {
                ++errors;
                continue;
            }
            if (checked.status == InsideStatus::NotFound) {
                missingRows.push_back(&entry);
                continue;
            }
            const gapfiles::FileFactsResult factRes = gapfiles::factsOfChecked(checked.path);
            if (factRes.status == gapfiles::FileFactsStatus::NotFound) {
                missingRows.push_back(&entry);
                continue;
            }
            if (factRes.status == gapfiles::FileFactsStatus::Error || !factRes.facts.regular) {
                ++errors;
                continue;
            }
            presentFile = DiscoveredFile{entry.workspacePath, checked.path, factRes.facts};
        }

        indexedPaths.insert(entry.workspacePath);
        Ordered meta = metadataOf(entry.metadata);
        if (!meta.is_object()) meta = Ordered::object();
        const bool wasOffline = isOfflineMetadata(meta);
        const std::optional<std::int64_t> recSize = recordedSizeOf(meta).value_or(entry.size);
        const std::optional<double> recMtime = recordedMtimeOf(meta);
        const std::optional<std::string> recHash = recordedHashOf(meta);
        const bool sameFingerprint = recSize.has_value() && *recSize == static_cast<std::int64_t>(presentFile->facts.size) &&
                                     recMtime.has_value() && std::trunc(*recMtime) == std::trunc(presentFile->facts.mtimeMs) &&
                                     recHash.has_value();
        if (sameFingerprint) {
            liveIndexedFingerprints[{presentFile->facts.size, *recHash}].push_back(entry.contentHash.value_or(std::string()));
            if (!wasOffline) continue;
            const std::string nextMeta = withFingerprint(meta, presentFile->facts, *recHash).dump();
            plannedUpdates.push_back(PlannedUpdate{entry.id, entry.contentType, entry.name, entry.workspacePath,
                                                   static_cast<std::int64_t>(presentFile->facts.size), nextMeta, false,
                                                   nextIsoAfter(entry.updatedAt), false, false, true, false});
            continue;
        }

        const auto pHash = getPartialHash(*presentFile);
        if (!pHash) {
            ++errors;
            continue;
        }
        liveIndexedFingerprints[{presentFile->facts.size, *pHash}].push_back(std::string());
        const std::string nextMeta = withFingerprint(meta, presentFile->facts, *pHash).dump();
        plannedUpdates.push_back(PlannedUpdate{entry.id, entry.contentType, entry.name, entry.workspacePath,
                                               static_cast<std::int64_t>(presentFile->facts.size), nextMeta, true,
                                               nextIsoAfter(entry.updatedAt), true, false, wasOffline, true});
    }

    // Step (b) pass 2: detect moved/renamed files by size + partial hash (+ mandatory full SHA-256 verification
    // whenever content_hash is recorded, including the single-candidate branch — CPP-24).
    int missing = 0;
    if (!missingRows.empty()) {
        std::map<std::uint64_t, std::vector<const DiscoveredFile*>> unindexedBySize;
        for (const auto& [rel, file] : discovered) {
            if (indexedPaths.contains(rel) || inFluxPaths.contains(rel)) continue;
            unindexedBySize[file.facts.size].push_back(&file);
        }

        struct MoveProposal {
            const DiscoveredFile* target = nullptr;
            std::string partialHash;
            bool verifiedFull = false;
        };
        std::map<std::string, MoveProposal> proposals;
        std::map<std::string, int> claims;

        for (const Entry* entry : missingRows) {
            const Ordered meta = metadataOf(entry->metadata);
            const std::optional<std::string> recHash = recordedHashOf(meta);
            if (!recHash) continue;
            const std::optional<std::int64_t> recSize = recordedSizeOf(meta).value_or(entry->size);
            if (!recSize || *recSize < 0) continue;
            const auto bucket = unindexedBySize.find(static_cast<std::uint64_t>(*recSize));
            if (bucket == unindexedBySize.end()) continue;

            std::vector<const DiscoveredFile*> partialMatches;
            for (const DiscoveredFile* candidate : bucket->second) {
                const auto h = getPartialHash(*candidate);
                if (h && *h == *recHash) partialMatches.push_back(candidate);
            }
            if (partialMatches.empty()) continue;

            const bool hasRecordedFullHash = entry->contentHash.has_value() && !entry->contentHash->empty();
            if (hasRecordedFullHash) {
                // CPP-24: always verify full SHA-256 against recorded content_hash, even for 1 candidate.
                std::vector<const DiscoveredFile*> fullMatches;
                for (const DiscoveredFile* candidate : partialMatches) {
                    const auto fh = getFullHash(*candidate);
                    if (fh && *fh == *entry->contentHash) fullMatches.push_back(candidate);
                }
                if (fullMatches.size() == 1) {
                    proposals.emplace(entry->id, MoveProposal{fullMatches.front(), *recHash, true});
                    claims[fullMatches.front()->rel] += 1;
                }
            } else if (partialMatches.size() == 1) {
                proposals.emplace(entry->id, MoveProposal{partialMatches.front(), *recHash, false});
                claims[partialMatches.front()->rel] += 1;
            }
        }

        for (const Entry* entry : missingRows) {
            const auto prop = proposals.find(entry->id);
            if (prop != proposals.end() && claims[prop->second.target->rel] == 1) {
                const DiscoveredFile* target = prop->second.target;
                indexedPaths.insert(target->rel);
                liveIndexedFingerprints[{target->facts.size, prop->second.partialHash}].push_back(
                    prop->second.verifiedFull ? entry->contentHash.value_or(std::string()) : std::string());
                Ordered meta = metadataOf(entry->metadata);
                if (!meta.is_object()) meta = Ordered::object();
                const bool wasOffline = isOfflineMetadata(meta);
                const std::string nextMeta = withFingerprint(meta, target->facts, prop->second.partialHash).dump();
                plannedUpdates.push_back(PlannedUpdate{entry->id, entry->contentType, fileNameOf(target->rel), target->rel,
                                                       static_cast<std::int64_t>(target->facts.size), nextMeta,
                                                       !prop->second.verifiedFull, nextIsoAfter(entry->updatedAt),
                                                       false, true, wasOffline, false});
                continue;
            }

            ++missing;
            Ordered meta = metadataOf(entry->metadata);
            if (!meta.is_object()) meta = Ordered::object();
            if (pruneMissing) {
                if (!isSystemEntityMetadata(meta)) {
                    plannedPrunes.push_back(PlannedPrune{entry->id, entry->workspacePath, entry->contentType});
                }
            } else if (!isOfflineMetadata(meta)) {
                meta["workspace_offline"] = true;
                plannedOfflines.push_back(PlannedOffline{entry->id, entry->workspacePath, meta.dump(), nextIsoAfter(entry->updatedAt)});
            }
        }
    }

    // Step (c): index remaining unindexed discovered media files, applying COPY_GRACE_MS deferral (CPP-23)
    // when a newly discovered file matches a live indexed original (copy-then-delete move in progress).
    const std::string projectKey = request.userId + ":" + folder->projectId;
    const auto prevWaitIt = waitingCopies.find(projectKey);
    const std::int64_t nowMs = transport::nowMs();
    std::map<std::string, std::int64_t> stillWaiting;
    for (const auto& [rel, file] : discovered) {
        if (indexedPaths.contains(rel) || inFluxPaths.contains(rel)) continue;
        const std::string name = fileNameOf(rel);
        const std::string contentType = normalizeContentType("", name);
        if (!isIndexedMediaType(contentType)) continue;
        const auto pHash = getPartialHash(file);
        if (!pHash) {
            ++errors;
            continue;
        }
        bool matchesLiveCopy = false;
        if (const auto liveIt = liveIndexedFingerprints.find({file.facts.size, *pHash});
            liveIt != liveIndexedFingerprints.end()) {
            for (const std::string& liveFull : liveIt->second) {
                if (liveFull.empty()) {
                    matchesLiveCopy = true;
                    break;
                }
                const auto candFull = getFullHash(file);
                if (candFull && *candFull == liveFull) {
                    matchesLiveCopy = true;
                    break;
                }
            }
        }
        if (matchesLiveCopy) {
            std::string waitKey = rel;
            waitKey.push_back('\0');
            waitKey += *pHash;
            std::int64_t since = nowMs;
            if (prevWaitIt != waitingCopies.end()) {
                if (const auto wit = prevWaitIt->second.find(waitKey); wit != prevWaitIt->second.end()) {
                    since = wit->second;
                }
            }
            if (nowMs - since < kCopyGraceMs) {
                stillWaiting.emplace(std::move(waitKey), since);
                continue;
            }
        }
        const std::string newId = transport::randomHex32();
        const std::string now = nowIso();
        const std::string metaJson = withFingerprint(Ordered::object(), file.facts, *pHash).dump();
        plannedCreates.push_back(PlannedCreate{newId, name, contentType, rel,
                                               static_cast<std::int64_t>(file.facts.size), metaJson, now});
        indexedPaths.insert(rel);
        liveIndexedFingerprints[{file.facts.size, *pHash}].push_back(std::string());
    }
    if (stillWaiting.empty()) waitingCopies.erase(projectKey);
    else waitingCopies[projectKey] = std::move(stillWaiting);

    int updated = 0;
    int pruned = 0;
    int created = 0;
    int moved = 0;
    int offline = 0;
    int online = 0;
    std::vector<std::string> createdAssetIds;
    std::vector<std::string> updatedAssetIds;
    std::vector<std::string> movedAssetIds;
    std::vector<std::string> offlineAssetIds;
    std::vector<wire::ChangeEvent> pendingEvents;
    std::vector<std::pair<std::string, std::string>> derivedToClean;

    const bool hasWrites = !plannedUpdates.empty() || !plannedOfflines.empty() || !plannedPrunes.empty() || !plannedCreates.empty();
    if (hasWrites) {
        Transaction tx(db.get());
        if (!tx.open()) return failed(refuse(ErrorCode::Busy, "the database is busy"));

        // CPP-19: recheck pending transfer placements inside the write transaction before mutating rows.
        std::set<std::string> livePlacements;
        collectPendingTransferPlacements(db.get(), request.userId, folder->projectId, livePlacements);

        for (const auto& u : plannedUpdates) {
            if (livePlacements.contains(u.workspacePath)) continue;
            Statement stmt(db.get(),
                           u.clearContentHash
                               ? "UPDATE nodetool_assets SET name = ?, workspace_path = ?, size = ?, metadata = ?, "
                                 "content_hash = NULL, updated_at = ? WHERE id = ? AND user_id = ?"
                               : "UPDATE nodetool_assets SET name = ?, workspace_path = ?, size = ?, metadata = ?, "
                                 "updated_at = ? WHERE id = ? AND user_id = ?");
            if (!stmt.text(u.name).text(u.workspacePath).integer(u.size).text(u.metadataJson)
                     .text(u.updatedAt).text(u.id).text(request.userId).done()) {
                return failed(refuse(ErrorCode::Internal, std::string("reconciliation update failed: ") + sqlite3_errmsg(db.get())));
            }
            if (sqlite3_changes(db.get()) > 0) {
                pendingEvents.push_back(eventOf("asset", u.id, folder->projectId, wire::Change::Updated, u.updatedAt, request.userId));
                if (u.isMove) {
                    ++moved;
                    movedAssetIds.push_back(u.id);
                    if (u.isOnline) ++online;
                } else {
                    if (u.isContentChange) ++updated;
                    if (u.isOnline) ++online;
                    updatedAssetIds.push_back(u.id);
                    if (u.invalidateDerived) derivedToClean.emplace_back(u.id, u.contentType);
                }
            }
        }

        for (const auto& o : plannedOfflines) {
            if (livePlacements.contains(o.workspacePath)) continue;
            Statement stmt(db.get(), "UPDATE nodetool_assets SET metadata = ?, updated_at = ? WHERE id = ? AND user_id = ?");
            if (!stmt.text(o.metadataJson).text(o.updatedAt).text(o.id).text(request.userId).done()) {
                return failed(refuse(ErrorCode::Internal, std::string("reconciliation offline update failed: ") + sqlite3_errmsg(db.get())));
            }
            if (sqlite3_changes(db.get()) > 0) {
                ++offline;
                offlineAssetIds.push_back(o.id);
                pendingEvents.push_back(eventOf("asset", o.id, folder->projectId, wire::Change::Updated, o.updatedAt, request.userId));
            }
        }

        bool prunedAnyUndo = false;
        std::unordered_set<std::string> prunedBlobHashes;
        for (const auto& p : plannedPrunes) {
            if (livePlacements.contains(p.workspacePath)) continue;
            if (!isAssetUnreferenced(db.get(), request.userId, p.id)) continue;
            if (!deleteTextDocumentVersionsIfPresent(db.get(), p.id)) {
                return failed(refuse(ErrorCode::Internal, std::string("reconciliation version delete failed: ") + sqlite3_errmsg(db.get())));
            }
            bool prunedUndo = false;
            if (!deleteSelfOwnedLiveHistoryInTx(db.get(), p.id, prunedUndo, &prunedBlobHashes)) {
                return failed(refuse(ErrorCode::Internal, std::string("reconciliation live history delete failed: ") + sqlite3_errmsg(db.get())));
            }
            if (prunedUndo) prunedAnyUndo = true;
            Statement del(db.get(), "DELETE FROM nodetool_assets WHERE id = ? AND user_id = ?");
            if (!del.text(p.id).text(request.userId).done()) {
                return failed(refuse(ErrorCode::Internal, std::string("reconciliation prune delete failed: ") + sqlite3_errmsg(db.get())));
            }
            if (sqlite3_changes(db.get()) > 0) {
                ++pruned;
                derivedToClean.emplace_back(p.id, p.contentType);
                pendingEvents.push_back(eventOf("asset", p.id, folder->projectId, wire::Change::Deleted, nowIso(), request.userId));
            }
        }

        for (const auto& c : plannedCreates) {
            if (livePlacements.contains(c.workspacePath)) continue;
            Statement ins(db.get(),
                          "INSERT INTO nodetool_assets (id, user_id, project_id, parent_id, name, content_type, "
                          "workspace_path, size, metadata, favorite, created_at, updated_at) "
                          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?)");
            if (!ins.text(c.id).text(request.userId).text(folder->projectId).text(request.userId)
                    .text(c.name).text(c.contentType).text(c.workspacePath).integer(c.size)
                    .text(c.metadataJson).text(c.createdAt).text(c.createdAt).done()) {
                return failed(refuse(ErrorCode::Internal, std::string("reconciliation insert failed: ") + sqlite3_errmsg(db.get())));
            }
            ++created;
            createdAssetIds.push_back(c.id);
            pendingEvents.push_back(eventOf("asset", c.id, folder->projectId, wire::Change::Created, c.createdAt, request.userId));
        }

        if (!tx.commit()) return failed(refuse(ErrorCode::Internal, "the rescan transaction could not commit"));
        if (prunedAnyUndo && !prunedBlobHashes.empty()) {
            (void)documentlive::sweepUnreferencedUndoBlobs(db.get(), database, request.userId,
                                                             folder->projectId, false, prunedBlobHashes);
        }
    }

    for (const auto& [id, contentType] : derivedToClean) {
        deleteDerivedFiles(assetsDir, request.userId, id, contentType, false);
    }

    // CPP-25: keep only fixed-size scalar counters in the frame result header and place
    // variable-length asset ID arrays into the frame payload JSON.
    GapOutcome out;
    out.events = std::move(pendingEvents);
    out.result = {
        {"updated", updated},
        {"missing", missing},
        {"pruned", pruned},
        {"errors", errors},
        {"total", static_cast<int>(rows.size())},
        {"files", static_cast<int>(discovered.size())},
        {"created", created},
        {"moved", moved},
        {"offline", offline},
        {"online", online},
    };
    out.responsePayload = Json{
        {"createdAssetIds", createdAssetIds},
        {"updatedAssetIds", updatedAssetIds},
        {"movedAssetIds", movedAssetIds},
        {"offlineAssetIds", offlineAssetIds},
    }.dump();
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
    recover(db.get(), options.database);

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
           method == "assets.createExternal" || method == "assets.copyToProject" ||
           method == "assets.moveToProject" || method == "assets.collectLinked" ||
           method == "projects.create" || method == "projects.disposeFolder";
}

std::string GapStore::keyOf(std::string_view method, const nlohmann::json& params) {
    if (method == "assets.updateMetadata" || method == "assets.replaceBytes" || method == "assets.localPath" || method == "assets.delete" ||
        method == "assets.relinkExternal") {
        return "asset:" + stringOf(params, "id");
    }
    if (method == "assets.moveToProject") {
        const std::string assetId = stringOf(params, "assetId");
        return "asset:" + (assetId.empty() ? stringOf(params, "id") : assetId);
    }
    if (method == "assets.copyToProject") return "asset:copy:" + stringOf(params, "projectId");
    if (method == "assets.createExternal") return "asset:external:" + stringOf(params, "projectId");
    if (method == "assets.collectLinked") return "asset:collect:" + stringOf(params, "projectId");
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
            dropHandleFiles(it->second.folder, it->second.handle);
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
