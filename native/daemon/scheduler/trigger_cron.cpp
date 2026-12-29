#include "trigger_cron.h"

#include <algorithm>
#include <array>
#include <bitset>
#include <cctype>
#include <charconv>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstring>
#include <deque>
#include <filesystem>
#include <fstream>
#include <limits>
#include <memory>
#include <mutex>
#include <sstream>
#include <unordered_map>
#include <unordered_set>
#include <vector>
#include <version>

#if defined(_WIN32) && (defined(_MSC_VER) || (defined(__cpp_lib_chrono) && __cpp_lib_chrono >= 201907L))
#define NODETOOL_CRON_USE_CHRONO_TZDB 1
#else
#define NODETOOL_CRON_USE_CHRONO_TZDB 0
#endif

namespace nodetool::daemon::server::triggers {
namespace {

constexpr std::int64_t kMinuteMs = 60'000;
constexpr std::int64_t kDaySec = 86'400;
constexpr std::int64_t kMinMinuteEpoch = std::numeric_limits<std::int64_t>::min() / kMinuteMs;
constexpr std::int64_t kMaxMinuteEpoch = std::numeric_limits<std::int64_t>::max() / kMinuteMs;
// Wall-clock minute bounds allow +/- 2 days beyond UTC int64_t millisecond bounds so positive
// and negative timezone offsets at INT64_MIN/INT64_MAX never overflow intermediate arithmetic
// (ASTRA-R4-CORE-21). Every value in [kMinWallMinuteEpoch, kMaxWallMinuteEpoch] * 60 fits
// inside int64_t seconds with ~1,000x headroom.
constexpr std::int64_t kWallMarginMinutes = std::int64_t{2} * 24 * 60;
constexpr std::int64_t kMinWallMinuteEpoch = kMinMinuteEpoch - kWallMarginMinutes;
constexpr std::int64_t kMaxWallMinuteEpoch = kMaxMinuteEpoch + kWallMarginMinutes;
// 8 years (2,928 days) covers non-leap century boundaries like 2096-02-29 -> 2104-02-29 (SCH-LOCK-9).
constexpr std::int64_t kMaxWalkMinutes = std::int64_t{8} * 366 * 24 * 60;
constexpr int kMaxSlotWalk = 100'000;
constexpr std::size_t kMaxCachedZones = 512;
constexpr std::size_t kMaxNegativeCachedZones = 128;

std::optional<std::int64_t> checkedAddInt64(std::int64_t a, std::int64_t b) noexcept {
    if (b > 0 && a > std::numeric_limits<std::int64_t>::max() - b) return std::nullopt;
    if (b < 0 && a < std::numeric_limits<std::int64_t>::min() - b) return std::nullopt;
    return a + b;
}

std::optional<std::int64_t> checkedSubInt64(std::int64_t a, std::int64_t b) noexcept {
    if (b < 0 && a > std::numeric_limits<std::int64_t>::max() + b) return std::nullopt;
    if (b > 0 && a < std::numeric_limits<std::int64_t>::min() + b) return std::nullopt;
    return a - b;
}

std::optional<std::int64_t> checkedMulInt64(std::int64_t a, std::int64_t b) noexcept {
    if (a == 0 || b == 0) return std::int64_t{0};
    constexpr auto kMax = std::numeric_limits<std::int64_t>::max();
    constexpr auto kMin = std::numeric_limits<std::int64_t>::min();
    if (a > 0) {
        if (b > 0) {
            if (a > kMax / b) return std::nullopt;
        } else {
            if (b < kMin / a) return std::nullopt;
        }
    } else {
        if (b > 0) {
            if (a < kMin / b) return std::nullopt;
        } else {
            if (a < kMax / b) return std::nullopt;
        }
    }
    return a * b;
}

std::int64_t floorDivInt64(std::int64_t num, std::int64_t den) noexcept {
    const std::int64_t q = num / den;
    const std::int64_t r = num % den;
    return (r < 0) ? (q - 1) : q;
}

std::string trim(std::string_view value) {
    std::size_t start = 0;
    while (start < value.size() && std::isspace(static_cast<unsigned char>(value[start]))) ++start;
    std::size_t end = value.size();
    while (end > start && std::isspace(static_cast<unsigned char>(value[end - 1]))) --end;
    return std::string(value.substr(start, end - start));
}

std::string upperAscii(std::string_view value) {
    std::string out(value);
    for (char& ch : out) ch = static_cast<char>(std::toupper(static_cast<unsigned char>(ch)));
    return out;
}

std::vector<std::string> splitWhitespace(std::string_view value) {
    std::vector<std::string> parts;
    std::size_t i = 0;
    while (i < value.size()) {
        while (i < value.size() && std::isspace(static_cast<unsigned char>(value[i]))) ++i;
        if (i >= value.size()) break;
        const std::size_t start = i;
        while (i < value.size() && !std::isspace(static_cast<unsigned char>(value[i]))) ++i;
        parts.emplace_back(value.substr(start, i - start));
    }
    return parts;
}

std::string joinSpaces(const std::vector<std::string>& parts) {
    std::string out;
    for (std::size_t i = 0; i < parts.size(); ++i) {
        if (i > 0) out.push_back(' ');
        out += parts[i];
    }
    return out;
}

// Civil calendar arithmetic (Howard Hinnant's algorithms).
// Days since 1970-01-01.
std::int64_t daysFromCivil(int y, unsigned m, unsigned d) noexcept {
    y -= m <= 2 ? 1 : 0;
    const std::int64_t era = (y >= 0 ? y : y - 399) / 400;
    const unsigned yoe = static_cast<unsigned>(y - era * 400);
    const unsigned doy = (153 * (m + (m > 2 ? -3 : 9)) + 2) / 5 + d - 1;
    const unsigned doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    return era * 146097 + static_cast<std::int64_t>(doe) - 719468;
}

struct CivilDate {
    int year = 1970;
    int month = 1;  // 1..12
    int day = 1;    // 1..31
    int dow = 4;    // 0=Sunday..6=Saturday
};

CivilDate civilFromDays(std::int64_t z) noexcept {
    const std::int64_t dow = ((z + 4) % 7 + 7) % 7;
    z += 719468;
    const std::int64_t era = (z >= 0 ? z : z - 146096) / 146097;
    const unsigned doe = static_cast<unsigned>(z - era * 146097);
    const unsigned yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    int y = static_cast<int>(yoe) + static_cast<int>(era * 400);
    const unsigned doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    const unsigned mp = (5 * doy + 2) / 153;
    const unsigned d = doy - (153 * mp + 2) / 5 + 1;
    const unsigned m = mp + (mp < 10 ? 3 : -9);
    y += (m <= 2 ? 1 : 0);
    return {y, static_cast<int>(m), static_cast<int>(d), static_cast<int>(dow)};
}

int daysInMonth(int year, int month) noexcept {
    static constexpr std::array<int, 12> kDays{31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31};
    if (month == 2) {
        const bool leap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0);
        return leap ? 29 : 28;
    }
    return kDays[static_cast<std::size_t>(month - 1)];
}

struct DateTime {
    int year = 1970;
    int month = 1;
    int day = 1;
    int hour = 0;
    int minute = 0;
    int second = 0;
    int dow = 4;  // 0=Sun..6=Sat
};

DateTime utcDateTime(std::int64_t epochSec) noexcept {
    std::int64_t days = epochSec / 86400;
    std::int64_t rem = epochSec % 86400;
    if (rem < 0) {
        rem += 86400;
        --days;
    }
    const CivilDate date = civilFromDays(days);
    const int hour = static_cast<int>(rem / 3600);
    rem %= 3600;
    const int minute = static_cast<int>(rem / 60);
    const int second = static_cast<int>(rem % 60);
    return {date.year, date.month, date.day, hour, minute, second, date.dow};
}

std::int64_t utcEpochSeconds(int year, int month, int day, int hour, int minute, int second) noexcept {
    return daysFromCivil(year, static_cast<unsigned>(month), static_cast<unsigned>(day)) * 86400 +
           static_cast<std::int64_t>(hour) * 3600 + static_cast<std::int64_t>(minute) * 60 + second;
}

// --- RFC 8536 TZif + POSIX TZ footer reader (POSIX) / chrono::tzdb (Windows) ---

#if !NODETOOL_CRON_USE_CHRONO_TZDB
struct PosixTransitionRule {
    enum class Kind { None, MmWd, Julian1, Julian0 };
    Kind kind = Kind::None;
    int month = 0;      // 1..12 for MmWd
    int week = 0;       // 1..5 for MmWd
    int dow = 0;        // 0..6 for MmWd
    int day = 0;        // Julian day
    int timeSec = 7200; // default 02:00:00
};

struct PosixTz {
    bool valid = false;
    int stdOffsetSec = 0;  // east-positive (opposite of POSIX sign!)
    bool hasDst = false;
    int dstOffsetSec = 0;
    PosixTransitionRule startRule;
    PosixTransitionRule endRule;
};

bool parseUnsignedInt(std::string_view s, std::size_t& pos, int& out) {
    if (pos >= s.size() || !std::isdigit(static_cast<unsigned char>(s[pos]))) return false;
    int val = 0;
    while (pos < s.size() && std::isdigit(static_cast<unsigned char>(s[pos]))) {
        val = val * 10 + (s[pos] - '0');
        ++pos;
    }
    out = val;
    return true;
}

bool parseTzAbbr(std::string_view s, std::size_t& pos) {
    if (pos >= s.size()) return false;
    if (s[pos] == '<') {
        ++pos;
        const std::size_t start = pos;
        while (pos < s.size() && s[pos] != '>') ++pos;
        if (pos >= s.size() || pos == start) return false;
        ++pos;
        return true;
    }
    const std::size_t start = pos;
    while (pos < s.size() && std::isalpha(static_cast<unsigned char>(s[pos]))) ++pos;
    return pos > start;
}

bool parseHmsOffset(std::string_view s, std::size_t& pos, int& secondsOut) {
    int sign = 1;
    if (pos < s.size() && s[pos] == '+') {
        ++pos;
    } else if (pos < s.size() && s[pos] == '-') {
        sign = -1;
        ++pos;
    }
    int hh = 0;
    if (!parseUnsignedInt(s, pos, hh)) return false;
    int mm = 0;
    int ss = 0;
    if (pos < s.size() && s[pos] == ':') {
        ++pos;
        if (!parseUnsignedInt(s, pos, mm)) return false;
        if (pos < s.size() && s[pos] == ':') {
            ++pos;
            if (!parseUnsignedInt(s, pos, ss)) return false;
        }
    }
    secondsOut = sign * (hh * 3600 + mm * 60 + ss);
    return true;
}

bool parseRule(std::string_view s, std::size_t& pos, PosixTransitionRule& rule) {
    if (pos >= s.size()) return false;
    if (s[pos] == 'M' || s[pos] == 'm') {
        ++pos;
        rule.kind = PosixTransitionRule::Kind::MmWd;
        if (!parseUnsignedInt(s, pos, rule.month) || pos >= s.size() || s[pos] != '.') return false;
        ++pos;
        if (!parseUnsignedInt(s, pos, rule.week) || pos >= s.size() || s[pos] != '.') return false;
        ++pos;
        if (!parseUnsignedInt(s, pos, rule.dow)) return false;
    } else if (s[pos] == 'J' || s[pos] == 'j') {
        ++pos;
        rule.kind = PosixTransitionRule::Kind::Julian1;
        if (!parseUnsignedInt(s, pos, rule.day)) return false;
    } else {
        rule.kind = PosixTransitionRule::Kind::Julian0;
        if (!parseUnsignedInt(s, pos, rule.day)) return false;
    }
    rule.timeSec = 7200;
    if (pos < s.size() && s[pos] == '/') {
        ++pos;
        if (!parseHmsOffset(s, pos, rule.timeSec)) return false;
    }
    return true;
}

PosixTz parsePosixTz(std::string_view spec) {
    PosixTz tz;
    std::size_t pos = 0;
    if (!parseTzAbbr(spec, pos)) return tz;
    int posixStd = 0;
    if (!parseHmsOffset(spec, pos, posixStd)) return tz;
    tz.stdOffsetSec = -posixStd;
    tz.valid = true;
    if (pos >= spec.size()) return tz;

    if (!parseTzAbbr(spec, pos)) return tz;
    tz.hasDst = true;
    if (pos < spec.size() && spec[pos] != ',') {
        int posixDst = 0;
        if (parseHmsOffset(spec, pos, posixDst)) {
            tz.dstOffsetSec = -posixDst;
        } else {
            tz.dstOffsetSec = tz.stdOffsetSec + 3600;
        }
    } else {
        tz.dstOffsetSec = tz.stdOffsetSec + 3600;
    }
    if (pos < spec.size() && spec[pos] == ',') {
        ++pos;
        if (!parseRule(spec, pos, tz.startRule)) {
            tz.hasDst = false;
            return tz;
        }
        if (pos >= spec.size() || spec[pos] != ',') {
            tz.hasDst = false;
            return tz;
        }
        ++pos;
        if (!parseRule(spec, pos, tz.endRule)) {
            tz.hasDst = false;
            return tz;
        }
    } else {
        tz.hasDst = false;
    }
    return tz;
}

std::int64_t ruleTransitionUtcSec(int year, const PosixTransitionRule& rule, int offsetBeforeSec) {
    std::int64_t dayEpoch = 0;
    if (rule.kind == PosixTransitionRule::Kind::MmWd) {
        const int dim = daysInMonth(year, rule.month);
        const std::int64_t firstDay = daysFromCivil(year, static_cast<unsigned>(rule.month), 1);
        const int firstDow = civilFromDays(firstDay).dow;
        int dayOfMonth = 1 + ((rule.dow - firstDow + 7) % 7) + (rule.week - 1) * 7;
        while (dayOfMonth > dim) dayOfMonth -= 7;
        dayEpoch = daysFromCivil(year, static_cast<unsigned>(rule.month), static_cast<unsigned>(dayOfMonth));
    } else if (rule.kind == PosixTransitionRule::Kind::Julian1) {
        const bool leap = (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0);
        int zeroBased = rule.day - 1;
        if (leap && rule.day >= 60) ++zeroBased;
        dayEpoch = daysFromCivil(year, 1, 1) + zeroBased;
    } else {
        dayEpoch = daysFromCivil(year, 1, 1) + rule.day;
    }
    return dayEpoch * 86400 + rule.timeSec - offsetBeforeSec;
}

int posixOffsetAt(const PosixTz& tz, std::int64_t utcSec) {
    if (!tz.hasDst) return tz.stdOffsetSec;
    const int year = utcDateTime(utcSec).year;
    const std::int64_t start = ruleTransitionUtcSec(year, tz.startRule, tz.stdOffsetSec);
    const std::int64_t end = ruleTransitionUtcSec(year, tz.endRule, tz.dstOffsetSec);
    if (start < end) {
        return (utcSec >= start && utcSec < end) ? tz.dstOffsetSec : tz.stdOffsetSec;
    }
    // Southern hemisphere: DST spans year boundary.
    return (utcSec >= end && utcSec < start) ? tz.stdOffsetSec : tz.dstOffsetSec;
}
#endif

// Immutable parsed timezone transition table (Rule 9, ASTRA-R4-CORE-22).
// Populated once on load and shared across threads read-only via std::shared_ptr<const TimeZoneData>.
struct TimeZoneData {
#if NODETOOL_CRON_USE_CHRONO_TZDB
    // Non-owning pointer into the C++20 std::chrono::tzdb table on Windows.
    const std::chrono::time_zone* chronoZone = nullptr;

    int offsetSecAt(std::int64_t utcSec) const {
        if (chronoZone == nullptr) return 0;
        try {
            const std::int64_t clampedSec = std::clamp(
                utcSec,
                utcEpochSeconds(1, 1, 1, 0, 0, 0),
                utcEpochSeconds(9999, 12, 31, 23, 59, 59));
            const auto tp = std::chrono::sys_seconds{std::chrono::seconds{clampedSec}};
            return static_cast<int>(chronoZone->get_info(tp).offset.count());
        } catch (const std::exception&) {
            return 0;
        }
    }
#else
    std::vector<std::int64_t> transitions;
    std::vector<std::uint8_t> typeIndices;
    std::vector<int> offsetsSec;
    int initialOffsetSec = 0;
    PosixTz footer;

    int offsetSecAt(std::int64_t utcSec) const {
        if (transitions.empty()) {
            if (footer.valid) return posixOffsetAt(footer, utcSec);
            return initialOffsetSec;
        }
        if (utcSec < transitions.front()) return initialOffsetSec;
        if (utcSec >= transitions.back() && footer.valid) {
            return posixOffsetAt(footer, utcSec);
        }
        const auto it = std::upper_bound(transitions.begin(), transitions.end(), utcSec);
        const std::size_t idx = static_cast<std::size_t>(std::distance(transitions.begin(), it) - 1);
        return offsetsSec[typeIndices[idx]];
    }
#endif
};

#if !NODETOOL_CRON_USE_CHRONO_TZDB
std::uint32_t readBe32(const unsigned char* p) noexcept {
    return (static_cast<std::uint32_t>(p[0]) << 24U) | (static_cast<std::uint32_t>(p[1]) << 16U) |
           (static_cast<std::uint32_t>(p[2]) << 8U) | static_cast<std::uint32_t>(p[3]);
}

std::int64_t readBe64(const unsigned char* p) noexcept {
    std::uint64_t v = 0;
    for (int i = 0; i < 8; ++i) v = (v << 8U) | static_cast<std::uint64_t>(p[i]);
    return static_cast<std::int64_t>(v);
}

bool parseTzifBlock(const unsigned char* data, std::size_t size, bool is64, std::size_t& consumed, TimeZoneData& out) {
    if (size < 44 || std::memcmp(data, "TZif", 4) != 0) return false;
    const std::uint32_t isutcnt = readBe32(data + 20);
    const std::uint32_t isstdcnt = readBe32(data + 24);
    const std::uint32_t leapcnt = readBe32(data + 28);
    const std::uint32_t timecnt = readBe32(data + 32);
    const std::uint32_t typecnt = readBe32(data + 36);
    const std::uint32_t charcnt = readBe32(data + 40);
    if (typecnt == 0) return false;
    const std::size_t timeSize = is64 ? 8 : 4;
    const std::size_t leapSize = is64 ? 12 : 8;
    const std::size_t needed = 44 + static_cast<std::size_t>(timecnt) * (timeSize + 1) +
                               static_cast<std::size_t>(typecnt) * 6 + charcnt +
                               static_cast<std::size_t>(leapcnt) * leapSize + isstdcnt + isutcnt;
    if (needed > size) return false;

    const unsigned char* p = data + 44;
    out.transitions.clear();
    out.transitions.reserve(timecnt);
    for (std::uint32_t i = 0; i < timecnt; ++i) {
        out.transitions.push_back(is64 ? readBe64(p) : static_cast<std::int32_t>(readBe32(p)));
        p += timeSize;
    }
    out.typeIndices.assign(p, p + timecnt);
    p += timecnt;

    out.offsetsSec.clear();
    out.offsetsSec.reserve(typecnt);
    int firstStd = 0;
    bool foundStd = false;
    for (std::uint32_t i = 0; i < typecnt; ++i) {
        const int off = static_cast<std::int32_t>(readBe32(p));
        const bool isDst = p[4] != 0;
        if (!foundStd && !isDst) {
            firstStd = off;
            foundStd = true;
        }
        out.offsetsSec.push_back(off);
        p += 6;
    }
    for (const std::uint8_t idx : out.typeIndices) {
        if (idx >= out.offsetsSec.size()) return false;
    }
    out.initialOffsetSec = foundStd ? firstStd : out.offsetsSec.front();
    consumed = needed;
    return true;
}
#endif

bool validZoneName(std::string_view name) {
    if (name.empty() || name.size() > 128 || name.front() == '/' || name.back() == '/') return false;
    if (name.find("..") != std::string_view::npos || name.find('\\') != std::string_view::npos) return false;
    for (const char ch : name) {
        const unsigned char u = static_cast<unsigned char>(ch);
        if (!(std::isalnum(u) || ch == '/' || ch == '_' || ch == '-' || ch == '+')) return false;
    }
    return true;
}

std::shared_ptr<const TimeZoneData> loadTimeZoneUncached(const std::string& name) {
    if (name == "UTC" || name == "Etc/UTC" || name == "GMT" || name == "Etc/GMT" || name == "Z") {
        // Shared immutable TimeZoneData avoids copying transition vectors across calls (SCH-PERF-2).
        return std::make_shared<TimeZoneData>();
    }

#if NODETOOL_CRON_USE_CHRONO_TZDB
    try {
        if (const std::chrono::time_zone* zone = std::chrono::locate_zone(name); zone != nullptr) {
            auto loaded = std::make_shared<TimeZoneData>();
            loaded->chronoZone = zone;
            return loaded;
        }
    } catch (const std::exception&) {
        // Unknown timezone name or tzdb lookup failure.
        return nullptr;
    }
    return nullptr;
#else
    namespace fs = std::filesystem;
    for (const char* root : {"/usr/share/zoneinfo", "/var/db/timezone/zoneinfo", "/etc/zoneinfo"}) {
        std::error_code ec;
        const fs::path candidate = fs::path(root) / name;
        if (!fs::is_regular_file(candidate, ec)) continue;
        std::ifstream file(candidate, std::ios::binary);
        if (!file) continue;
        const std::vector<unsigned char> bytes((std::istreambuf_iterator<char>(file)), std::istreambuf_iterator<char>());
        if (bytes.size() < 44 || std::memcmp(bytes.data(), "TZif", 4) != 0) continue;
        const char ver = static_cast<char>(bytes[4]);
        std::size_t consumed1 = 0;
        TimeZoneData v1;
        if (!parseTzifBlock(bytes.data(), bytes.size(), false, consumed1, v1)) continue;
        if ((ver == '2' || ver == '3' || ver == '4') && consumed1 < bytes.size()) {
            std::size_t consumed2 = 0;
            TimeZoneData v2;
            if (parseTzifBlock(bytes.data() + consumed1, bytes.size() - consumed1, true, consumed2, v2)) {
                const std::size_t footerStart = consumed1 + consumed2;
                if (footerStart < bytes.size()) {
                    // NOLINTNEXTLINE(cppcoreguidelines-pro-type-reinterpret-cast): TZif footer is ASCII bytes
                    std::string footer(reinterpret_cast<const char*>(bytes.data() + footerStart), bytes.size() - footerStart);
                    const std::string trimmed = trim(footer);
                    if (!trimmed.empty()) v2.footer = parsePosixTz(trimmed);
                }
                return std::make_shared<const TimeZoneData>(std::move(v2));
            }
        }
        return std::make_shared<const TimeZoneData>(std::move(v1));
    }
    return nullptr;
#endif
}

} // namespace

// Thread-safe: `mutex` guards all cache containers. Shared immutable TimeZoneData
// values are returned as shared_ptr<const TimeZoneData> so callers read transitions
// without copying vectors or holding the mutex during cron walks (SCH-PERF-2, SCH-PERF-4).
struct TimeZoneCache::Impl {
    std::mutex mutex;
    std::unordered_map<std::string, std::shared_ptr<const TimeZoneData>> zones;
    std::deque<std::string> zoneOrder;
    std::unordered_set<std::string> invalidZones;
    std::deque<std::string> invalidOrder;

    std::shared_ptr<const TimeZoneData> get(const std::string& name) {
        {
            const std::lock_guard lock(mutex);
            if (const auto it = zones.find(name); it != zones.end()) return it->second;
            if (invalidZones.contains(name)) return nullptr;
        }
        auto loaded = loadTimeZoneUncached(name);
        const std::lock_guard lock(mutex);
        if (loaded) {
            auto [it, inserted] = zones.emplace(name, loaded);
            if (inserted) {
                zoneOrder.push_back(name);
                while (zones.size() > kMaxCachedZones && !zoneOrder.empty()) {
                    zones.erase(zoneOrder.front());
                    zoneOrder.pop_front();
                }
            }
            return it->second;
        }
        if (invalidZones.insert(name).second) {
            invalidOrder.push_back(name);
            while (invalidZones.size() > kMaxNegativeCachedZones && !invalidOrder.empty()) {
                invalidZones.erase(invalidOrder.front());
                invalidOrder.pop_front();
            }
        }
        return nullptr;
    }
};

TimeZoneCache::TimeZoneCache() : m_impl(std::make_unique<Impl>()) {}
TimeZoneCache::~TimeZoneCache() = default;

namespace {

std::shared_ptr<const TimeZoneData> loadTimeZone(std::string_view zoneName, TimeZoneCache* tzCache) {
    const std::string name = trim(zoneName);
    if (!validZoneName(name)) return nullptr;
    if (name == "UTC" || name == "Etc/UTC" || name == "GMT" || name == "Etc/GMT" || name == "Z") {
        return loadTimeZoneUncached(name);
    }
    if (tzCache != nullptr) {
        return tzCache->impl().get(name);
    }
    return loadTimeZoneUncached(name);
}

// --- 5-field Vixie cron parser ---

struct CronPattern {
    std::bitset<60> minutes;
    std::bitset<24> hours;
    std::bitset<32> dom;    // 1..31
    std::bitset<13> months; // 1..12
    std::bitset<7> dow;     // 0..6 (Sunday=0)
    bool domWildcard = false;
    bool dowWildcard = false;
    bool hourWildcard = false;

    bool matchesDate(int month, int day, int dayOfWeek) const noexcept {
        if (month < 1 || month >= static_cast<int>(months.size()) || !months[static_cast<std::size_t>(month)]) return false;
        const bool domHit = day >= 0 && day < static_cast<int>(dom.size()) && dom[static_cast<std::size_t>(day)];
        const bool dowHit = dayOfWeek >= 0 && dayOfWeek < static_cast<int>(dow.size()) && dow[static_cast<std::size_t>(dayOfWeek)];
        if (domWildcard && dowWildcard) return true;
        if (domWildcard) return dowHit;
        if (dowWildcard) return domHit;
        return domHit || dowHit; // Vixie cron OR-semantics when both DOM and DOW are restricted.
    }

    bool matches(const DateTime& dt) const noexcept {
        if (dt.minute < 0 || dt.minute >= static_cast<int>(minutes.size())) return false;
        if (dt.hour < 0 || dt.hour >= static_cast<int>(hours.size())) return false;
        return minutes[static_cast<std::size_t>(dt.minute)] &&
               hours[static_cast<std::size_t>(dt.hour)] &&
               matchesDate(dt.month, dt.day, dt.dow);
    }
};

std::optional<int> parseFieldToken(std::string_view raw, int minVal, int maxVal, bool isMonth, bool isDow) {
    const std::string token = upperAscii(raw);
    if (token.empty()) return std::nullopt;
    if (isMonth) {
        static constexpr std::array<std::string_view, 12> kMonths{
            "JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"};
        for (int i = 0; i < 12; ++i) {
            if (token == kMonths[static_cast<std::size_t>(i)]) return i + 1;
        }
    }
    if (isDow) {
        static constexpr std::array<std::string_view, 7> kDays{"SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"};
        for (int i = 0; i < 7; ++i) {
            if (token == kDays[static_cast<std::size_t>(i)]) return i;
        }
    }
    for (const char ch : token) {
        if (!std::isdigit(static_cast<unsigned char>(ch))) return std::nullopt;
    }
    int value = 0;
    const auto [end, ec] = std::from_chars(token.data(), token.data() + token.size(), value);
    if (ec != std::errc() || end != token.data() + token.size()) return std::nullopt;
    // Preserve 7 as distinct from 0 here so ranges like 0-7 and 5-7 expand cleanly before
    // mapping 7 -> 0 in parseField (SCH-LOCK-9 TS croner parity).
    const int upper = isDow ? 7 : maxVal;
    if (value < minVal || value > upper) return std::nullopt;
    return value;
}

template <std::size_t N>
std::optional<std::string> parseField(std::string_view field, int minVal, int maxVal, bool isMonth, bool isDow,
                                      std::bitset<N>& bits, bool* isWildcard = nullptr) {
    bits.reset();
    if (isWildcard) *isWildcard = (field == "*" || field.starts_with("*/"));
    const std::int64_t maxSpan = static_cast<std::int64_t>((isDow ? 7 : maxVal) - minVal) + 1;
    std::size_t start = 0;
    while (start <= field.size()) {
        const std::size_t comma = field.find(',', start);
        const std::string_view part =
            comma == std::string_view::npos ? field.substr(start) : field.substr(start, comma - start);
        if (part.empty()) return "empty list item";

        const std::size_t slash = part.find('/');
        const std::string_view rangePart = slash == std::string_view::npos ? part : part.substr(0, slash);
        std::int64_t step = 1;
        if (slash != std::string_view::npos) {
            const std::string_view stepStr = part.substr(slash + 1);
            if (stepStr.empty()) return "missing step value";
            for (const char ch : stepStr) {
                if (!std::isdigit(static_cast<unsigned char>(ch))) return "invalid step value";
            }
            const auto [end, ec] = std::from_chars(stepStr.data(), stepStr.data() + stepStr.size(), step);
            if (ec != std::errc() || end != stepStr.data() + stepStr.size()) return "invalid step value";
            if (step <= 0) return "step must be positive";
            // SCH-LOCK-1: clamp step to maxSpan so `v += step` cannot overflow or wrap.
            if (step > maxSpan) step = maxSpan;
        }

        std::int64_t rangeStart = minVal;
        std::int64_t rangeEnd = maxVal;
        if (rangePart == "*") {
            rangeStart = minVal;
            rangeEnd = maxVal;
        } else if (const std::size_t dash = rangePart.find('-'); dash != std::string_view::npos) {
            const auto a = parseFieldToken(rangePart.substr(0, dash), minVal, maxVal, isMonth, isDow);
            const auto b = parseFieldToken(rangePart.substr(dash + 1), minVal, maxVal, isMonth, isDow);
            if (!a || !b) return "invalid range";
            rangeStart = *a;
            rangeEnd = *b;
            if (isDow && rangeStart > rangeEnd && rangeEnd == 0) {
                // Allow wrap-around ranges ending at Sunday (e.g. FRI-SUN or 5-0).
                rangeEnd = 7;
            }
            if (rangeStart > rangeEnd) return "range start exceeds end";
        } else {
            const auto single = parseFieldToken(rangePart, minVal, maxVal, isMonth, isDow);
            if (!single) return "invalid field value";
            rangeStart = *single;
            rangeEnd = (slash == std::string_view::npos) ? *single : std::max<std::int64_t>(*single, maxVal);
        }

        for (std::int64_t v = rangeStart; v <= rangeEnd; v += step) {
            const std::int64_t mapped = (isDow && v == 7) ? 0 : v;
            bits.set(static_cast<std::size_t>(mapped));
        }

        if (comma == std::string_view::npos) break;
        start = comma + 1;
    }
    if (bits.none()) return "field matches no value";
    return std::nullopt;
}

bool parseCron(std::string_view expr, CronPattern& out, std::string& error) {
    const std::string trimmed = trim(expr);
    if (trimmed.empty()) {
        error = "Cron expression is empty. Use five fields, for example 0 8 * * 1-5.";
        return false;
    }
    const auto fields = splitWhitespace(trimmed);
    const std::string normalized = joinSpaces(fields);
    if (fields.size() != 5) {
        error = "Cron expression \"" + normalized + "\" has " + std::to_string(fields.size()) +
                " fields. Use exactly 5: minute, hour, day of month, month, day of week.";
        return false;
    }
    out = CronPattern{};
    out.hourWildcard = fields[1].starts_with('*');
    if (auto err = parseField(fields[0], 0, 59, false, false, out.minutes)) {
        error = "Invalid cron expression \"" + normalized + "\": minute " + *err;
        return false;
    }
    if (auto err = parseField(fields[1], 0, 23, false, false, out.hours)) {
        error = "Invalid cron expression \"" + normalized + "\": hour " + *err;
        return false;
    }
    if (auto err = parseField(fields[2], 1, 31, false, false, out.dom, &out.domWildcard)) {
        error = "Invalid cron expression \"" + normalized + "\": day of month " + *err;
        return false;
    }
    if (auto err = parseField(fields[3], 1, 12, true, false, out.months)) {
        error = "Invalid cron expression \"" + normalized + "\": month " + *err;
        return false;
    }
    if (auto err = parseField(fields[4], 0, 6, false, true, out.dow, &out.dowWildcard)) {
        error = "Invalid cron expression \"" + normalized + "\": day of week " + *err;
        return false;
    }
    // Note: standard Vixie cron treats `*` (without step) as wildcard for DOM/DOW OR-semantics.
    out.domWildcard = (fields[2] == "*");
    out.dowWildcard = (fields[4] == "*");
    return true;
}

// Next UTC whole-minute slot strictly after `afterSec`, returned in epoch seconds.
// Operating in seconds keeps local wall-clock timezone arithmetic well inside int64_t even
// when UTC instants sit at INT64_MIN/INT64_MAX milliseconds (ASTRA-R4-CORE-21).
std::optional<std::int64_t> nextUtcSlotSec(const CronPattern& pattern, std::int64_t afterSec) {
    const auto startMinute = checkedAddInt64(floorDivInt64(afterSec, 60), 1);
    if (!startMinute || *startMinute < kMinWallMinuteEpoch || *startMinute > kMaxWallMinuteEpoch) {
        return std::nullopt;
    }
    std::int64_t minuteEpoch = *startMinute;
    const std::int64_t maxMinute =
        (minuteEpoch > kMaxWallMinuteEpoch - kMaxWalkMinutes) ? kMaxWallMinuteEpoch : (minuteEpoch + kMaxWalkMinutes);
    while (minuteEpoch <= maxMinute) {
        const auto sec = checkedMulInt64(minuteEpoch, 60);
        if (!sec) return std::nullopt;
        const DateTime dt = utcDateTime(*sec);
        if (!pattern.months.test(static_cast<std::size_t>(dt.month))) {
            const int nextMonth = dt.month == 12 ? 1 : dt.month + 1;
            if (dt.month == 12 && dt.year == std::numeric_limits<int>::max()) return std::nullopt;
            const int nextYear = dt.month == 12 ? dt.year + 1 : dt.year;
            minuteEpoch = floorDivInt64(utcEpochSeconds(nextYear, nextMonth, 1, 0, 0, 0), 60);
            continue;
        }
        if (!pattern.matchesDate(dt.month, dt.day, dt.dow)) {
            const int dim = daysInMonth(dt.year, dt.month);
            const int nextDay = dt.day == dim ? 1 : dt.day + 1;
            const int nextMonth = dt.day == dim ? (dt.month == 12 ? 1 : dt.month + 1) : dt.month;
            if (dt.day == dim && dt.month == 12 && dt.year == std::numeric_limits<int>::max()) return std::nullopt;
            const int nextYear = (dt.day == dim && dt.month == 12) ? dt.year + 1 : dt.year;
            minuteEpoch = floorDivInt64(utcEpochSeconds(nextYear, nextMonth, nextDay, 0, 0, 0), 60);
            continue;
        }
        if (!pattern.hours.test(static_cast<std::size_t>(dt.hour))) {
            const int nextHour = dt.hour + 1;
            if (nextHour < 24) {
                minuteEpoch = floorDivInt64(utcEpochSeconds(dt.year, dt.month, dt.day, nextHour, 0, 0), 60);
            } else {
                const int dim = daysInMonth(dt.year, dt.month);
                const int nextDay = dt.day == dim ? 1 : dt.day + 1;
                const int nextMonth = dt.day == dim ? (dt.month == 12 ? 1 : dt.month + 1) : dt.month;
                if (dt.day == dim && dt.month == 12 && dt.year == std::numeric_limits<int>::max()) return std::nullopt;
                const int nextYear = (dt.day == dim && dt.month == 12) ? dt.year + 1 : dt.year;
                minuteEpoch = floorDivInt64(utcEpochSeconds(nextYear, nextMonth, nextDay, 0, 0, 0), 60);
            }
            continue;
        }
        if (pattern.minutes.test(static_cast<std::size_t>(dt.minute))) {
            return sec;
        }
        if (minuteEpoch == maxMinute) break;
        ++minuteEpoch;
    }
    return std::nullopt;
}

// Mirrors wallSlotInstantMs in packages/nodes-utils/src/cron-schedule.ts in epoch seconds so
// representable instants near INT64_MAX/INT64_MIN ms never overflow local wall arithmetic.
std::optional<std::int64_t> wallSlotInstantSec(const TimeZoneData& tz, std::int64_t wallSec) {
    const auto wallMinusDay = checkedSubInt64(wallSec, kDaySec);
    const auto wallPlusDay = checkedAddInt64(wallSec, kDaySec);
    const std::int64_t before =
        static_cast<std::int64_t>(tz.offsetSecAt(wallMinusDay.value_or(std::numeric_limits<std::int64_t>::min())));
    const std::int64_t after =
        static_cast<std::int64_t>(tz.offsetSecAt(wallPlusDay.value_or(std::numeric_limits<std::int64_t>::max())));
    std::vector<std::int64_t> candidates;
    for (const std::int64_t offset : {before, after}) {
        const auto instant = checkedSubInt64(wallSec, offset);
        if (!instant) continue;
        if (static_cast<std::int64_t>(tz.offsetSecAt(*instant)) == offset) {
            if (std::find(candidates.begin(), candidates.end(), *instant) == candidates.end()) {
                candidates.push_back(*instant);
            }
        }
    }
    if (!candidates.empty()) {
        return *std::min_element(candidates.begin(), candidates.end());
    }
    // Spring-forward gap: binary search for the first UTC second after the gap.
    const auto lowOpt = checkedSubInt64(wallSec, std::max(before, after));
    const auto highOpt = checkedSubInt64(wallSec, std::min(before, after));
    if (!lowOpt || !highOpt || *lowOpt > *highOpt) return std::nullopt;
    std::int64_t low = *lowOpt;
    std::int64_t high = *highOpt;
    const std::int64_t offsetBeforeGap = static_cast<std::int64_t>(tz.offsetSecAt(low));
    while (static_cast<std::uint64_t>(high) - static_cast<std::uint64_t>(low) > 1U) {
        const std::uint64_t span = static_cast<std::uint64_t>(high) - static_cast<std::uint64_t>(low);
        const std::int64_t middle =
            static_cast<std::int64_t>(static_cast<std::uint64_t>(low) + (span / 2U));
        if (static_cast<std::int64_t>(tz.offsetSecAt(middle)) == offsetBeforeGap) low = middle;
        else high = middle;
    }
    return high;
}

std::optional<double> readStrictNumber(const nlohmann::json& config, const char* key, double fallback) {
    if (!config.is_object()) return fallback;
    const auto it = config.find(key);
    if (it == config.end() || it->is_null()) return fallback;
    if (it->is_number()) {
        const double v = it->get<double>();
        return std::isfinite(v) ? std::optional<double>(v) : std::nullopt;
    }
    if (it->is_string()) {
        try {
            const std::string s = trim(it->get_ref<const std::string&>());
            if (s.empty()) return std::nullopt;
            std::size_t consumed = 0;
            const double v = std::stod(s, &consumed);
            return (consumed == s.size() && std::isfinite(v)) ? std::optional<double>(v) : std::nullopt;
        } catch (...) {
            return std::nullopt;
        }
    }
    return std::nullopt;
}

bool readBool(const nlohmann::json& config, const char* key, bool fallback) {
    if (!config.is_object()) return fallback;
    const auto it = config.find(key);
    if (it == config.end() || it->is_null()) return fallback;
    if (it->is_boolean()) return it->get<bool>();
    if (it->is_number_integer()) return it->get<std::int64_t>() != 0;
    return fallback;
}

} // namespace

std::optional<std::string> cronExprError(std::string_view expr) {
    CronPattern pattern;
    std::string error;
    if (!parseCron(expr, pattern, error)) return error;
    // Check that the expression actually matches at least one date (e.g. reject 0 0 30 2 *).
    const std::int64_t probeSec = utcEpochSeconds(2024, 1, 1, 0, 0, 0);
    if (!nextUtcSlotSec(pattern, probeSec)) {
        const std::string normalized = joinSpaces(splitWhitespace(trim(expr)));
        return "Cron expression \"" + normalized + "\" never matches a date.";
    }
    return std::nullopt;
}

std::optional<std::string> cronTimezoneError(std::string_view timezone, TimeZoneCache* tzCache) {
    const std::string zone = trim(timezone);
    if (zone.empty()) {
        return "Timezone is empty. Use an IANA name such as Europe/Berlin or " + std::string(kDefaultCronTz) + ".";
    }
    if (!loadTimeZone(zone, tzCache)) {
        return "Unknown timezone \"" + zone + "\". Use an IANA name such as Europe/Berlin or America/New_York.";
    }
    return std::nullopt;
}

std::optional<std::string> cronScheduleError(std::string_view expr, std::string_view timezone, TimeZoneCache* tzCache) {
    if (auto err = cronExprError(expr)) return err;
    return cronTimezoneError(timezone, tzCache);
}

std::optional<std::string> intervalScheduleError(const nlohmann::json& config) {
    const auto intervalSeconds = readStrictNumber(config, "interval_seconds", kDefaultIntervalSeconds);
    if (!intervalSeconds || *intervalSeconds <= 0.0 || *intervalSeconds > kMaxIntervalSeconds) {
        return "interval_seconds must be a positive number up to 315360000 seconds.";
    }
    const auto initialDelaySeconds = readStrictNumber(config, "initial_delay_seconds", 0.0);
    if (!initialDelaySeconds || *initialDelaySeconds < 0.0 || *initialDelaySeconds > kMaxInitialDelaySeconds) {
        return "initial_delay_seconds must be a non-negative number up to 315360000 seconds.";
    }
    return std::nullopt;
}

std::optional<std::int64_t> nextCronFireMs(std::string_view expr, std::string_view timezone, std::int64_t afterMs,
                                           TimeZoneCache* tzCache) {
    CronPattern pattern;
    std::string error;
    if (!parseCron(expr, pattern, error)) return std::nullopt;
    const auto tz = loadTimeZone(timezone, tzCache);
    if (!tz) return std::nullopt;

    if (pattern.hourWildcard) {
        // Wildcard hour fires in real time: walk real-time instants after afterMs and check zone wall clock.
        // SCH-PERF-2: jump non-matching dates directly via nextUtcSlotSec instead of stepping 201 iterations/day.
        // ASTRA-R3-CORE-16 & ASTRA-R4-CORE-21: compute wall-clock matching in seconds so representable UTC
        // instants near INT64_MAX/INT64_MIN are never discarded when adding a timezone offset, and apply
        // the int64_t millisecond representability check only to the returned UTC instant.
        const auto startMinute = checkedAddInt64(floorDivInt64(afterMs, kMinuteMs), 1);
        if (!startMinute || *startMinute < kMinMinuteEpoch || *startMinute > kMaxMinuteEpoch) {
            return std::nullopt;
        }
        std::int64_t minuteEpoch = *startMinute;
        const std::int64_t maxMinute =
            (minuteEpoch > kMaxMinuteEpoch - kMaxWalkMinutes) ? kMaxMinuteEpoch : (minuteEpoch + kMaxWalkMinutes);
        constexpr std::int64_t kThreeHoursSec = std::int64_t{3} * 3600;
        while (minuteEpoch <= maxMinute) {
            const auto instantSecOpt = checkedMulInt64(minuteEpoch, 60);
            if (!instantSecOpt) return std::nullopt;
            const std::int64_t instantSec = *instantSecOpt;
            const std::int64_t offsetSec = static_cast<std::int64_t>(tz->offsetSecAt(instantSec));
            const auto wallSecOpt = checkedAddInt64(instantSec, offsetSec);
            if (!wallSecOpt) {
                if (minuteEpoch == maxMinute) break;
                ++minuteEpoch;
                continue;
            }
            const std::int64_t wallSec = *wallSecOpt;
            const DateTime wall = utcDateTime(wallSec);
            if (pattern.matches(wall)) return checkedMulInt64(minuteEpoch, kMinuteMs);

            if (!pattern.matchesDate(wall.month, wall.day, wall.dow)) {
                // Only jump across days when not within 3 hours of a potential midnight fall-back
                // onto a previously matching day.
                const auto plus3h = checkedAddInt64(instantSec, kThreeHoursSec);
                if (wall.hour >= 3 || (plus3h && static_cast<std::int64_t>(tz->offsetSecAt(*plus3h)) == offsetSec)) {
                    const auto nextWallSec = nextUtcSlotSec(pattern, wallSec);
                    if (!nextWallSec) return std::nullopt;
                    std::optional<std::int64_t> jumpInstantSec;
                    const auto wallGap = checkedSubInt64(*nextWallSec, wallSec);
                    if (wallGap && *wallGap > 2 * kDaySec) {
                        // Safe across all Earth timezone offsets ([-14h, +14h]).
                        jumpInstantSec = checkedSubInt64(*nextWallSec, kDaySec);
                    } else {
                        const auto nearBefore = checkedSubInt64(*nextWallSec, kDaySec);
                        const auto nearAfter = checkedAddInt64(*nextWallSec, kDaySec);
                        const std::int64_t maxNearOffset = std::max({
                            static_cast<std::int64_t>(
                                tz->offsetSecAt(nearBefore.value_or(std::numeric_limits<std::int64_t>::min()))),
                            static_cast<std::int64_t>(tz->offsetSecAt(*nextWallSec)),
                            static_cast<std::int64_t>(
                                tz->offsetSecAt(nearAfter.value_or(std::numeric_limits<std::int64_t>::max()))),
                        });
                        if (const auto base = checkedSubInt64(*nextWallSec, maxNearOffset)) {
                            jumpInstantSec = checkedSubInt64(*base, kThreeHoursSec);
                        }
                    }
                    if (jumpInstantSec) {
                        const std::int64_t jumpMinute = floorDivInt64(*jumpInstantSec, 60);
                        if (jumpMinute > minuteEpoch) {
                            minuteEpoch = jumpMinute;
                            continue;
                        }
                    }
                }
            }
            if (minuteEpoch == maxMinute) break;
            ++minuteEpoch;
        }
        return std::nullopt;
    }

    // Fixed hour: walk wall-clock slots in seconds and resolve each through wallSlotInstantSec,
    // checking int64_t millisecond representability only on the resolved UTC instant.
    const std::int64_t afterSec = floorDivInt64(afterMs, 1000);
    const auto startWallSec = checkedAddInt64(afterSec, static_cast<std::int64_t>(tz->offsetSecAt(afterSec)));
    if (!startWallSec) return std::nullopt;
    std::int64_t wallSec = *startWallSec;
    for (int walked = 0; walked < kMaxSlotWalk; ++walked) {
        const auto slotSec = nextUtcSlotSec(pattern, wallSec);
        if (!slotSec) return std::nullopt;
        wallSec = *slotSec;
        const auto instantSec = wallSlotInstantSec(*tz, wallSec);
        if (!instantSec) return std::nullopt;
        const auto instantMs = checkedMulInt64(*instantSec, 1000);
        if (!instantMs) {
            if (*instantSec > 0) return std::nullopt;
            continue;
        }
        if (*instantMs > afterMs) return instantMs;
    }
    return std::nullopt;
}

std::optional<std::int64_t> parseIsoMs(std::string_view iso) {
    const std::string s = trim(iso);
    if (s.size() < 19) return std::nullopt;
    const auto parseDigits = [](std::string_view text, std::size_t pos, std::size_t count, int& out) -> bool {
        if (pos + count > text.size()) return false;
        int val = 0;
        for (std::size_t i = 0; i < count; ++i) {
            const unsigned char c = static_cast<unsigned char>(text[pos + i]);
            if (c < '0' || c > '9') return false;
            val = val * 10 + static_cast<int>(c - '0');
        }
        out = val;
        return true;
    };
    int year = 0, month = 0, day = 0, hour = 0, minute = 0, second = 0;
    const bool sepOk = s[4] == '-' && s[7] == '-' && (s[10] == 'T' || s[10] == ' ') && s[13] == ':' && s[16] == ':';
    if (!sepOk || !parseDigits(s, 0, 4, year) || !parseDigits(s, 5, 2, month) || !parseDigits(s, 8, 2, day) ||
        !parseDigits(s, 11, 2, hour) || !parseDigits(s, 14, 2, minute) || !parseDigits(s, 17, 2, second)) {
        return std::nullopt;
    }
    // SCH-LOCK-9: validate day against actual calendar month length (including leap years).
    if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1 || day > daysInMonth(year, month) ||
        hour < 0 || hour > 23 || minute < 0 || minute > 59 || second < 0 || second > 60) {
        return std::nullopt;
    }
    std::size_t pos = 19;
    int ms = 0;
    if (pos < s.size() && s[pos] == '.') {
        ++pos;
        const std::size_t fracStart = pos;
        int scale = 100;
        while (pos < s.size() && std::isdigit(static_cast<unsigned char>(s[pos]))) {
            if (scale > 0) {
                ms += (s[pos] - '0') * scale;
                scale /= 10;
            }
            ++pos;
        }
        if (pos == fracStart) return std::nullopt;
    }
    int tzOffsetSec = 0;
    if (pos < s.size()) {
        if (s[pos] == 'Z' || s[pos] == 'z') {
            ++pos;
        } else if (s[pos] == '+' || s[pos] == '-') {
            const int sign = s[pos] == '+' ? 1 : -1;
            ++pos;
            int tzh = 0, tzm = 0;
            if (!parseDigits(s, pos, 2, tzh)) return std::nullopt;
            pos += 2;
            if (pos < s.size()) {
                if (s[pos] == ':') {
                    ++pos;
                    if (!parseDigits(s, pos, 2, tzm)) return std::nullopt;
                    pos += 2;
                } else {
                    // Support compact ISO-8601 +HHMM / -HHMM offsets (SCH-LOCK-9).
                    if (!parseDigits(s, pos, 2, tzm)) return std::nullopt;
                    pos += 2;
                }
            }
            if (tzh > 23 || tzm > 59) return std::nullopt;
            tzOffsetSec = sign * (tzh * 3600 + tzm * 60);
        } else {
            return std::nullopt;
        }
    }
    if (pos != s.size()) return std::nullopt;
    return (utcEpochSeconds(year, month, day, hour, minute, second) - tzOffsetSec) * 1000 + ms;
}

std::string isoFromMs(std::int64_t epochMs) {
    std::int64_t sec = epochMs / 1000;
    std::int64_t ms = epochMs % 1000;
    if (ms < 0) {
        ms += 1000;
        --sec;
    }
    const DateTime dt = utcDateTime(sec);
    char buf[32];
    std::snprintf(buf, sizeof(buf), "%04d-%02d-%02dT%02d:%02d:%02d.%03lldZ", dt.year, dt.month, dt.day, dt.hour, dt.minute, dt.second,
                  static_cast<long long>(ms));
    return std::string(buf);
}

std::optional<CronSettings> scheduleCronSettings(const ScheduleRowView& row) {
    if (row.kind != kScheduleKind || !row.config.is_object()) return std::nullopt;
    const auto it = row.config.find("cron_expr");
    if (it == row.config.end() || !it->is_string()) return std::nullopt;
    std::string tz(kDefaultCronTz);
    if (const auto tzIt = row.config.find("cron_tz"); tzIt != row.config.end() && tzIt->is_string()) {
        tz = tzIt->get<std::string>();
    }
    return CronSettings{it->get<std::string>(), std::move(tz)};
}

std::optional<ScheduleTiming> computeScheduleTiming(const ScheduleRowView& row, TimeZoneCache* tzCache) {
    if (row.kind != kScheduleKind) return std::nullopt;
    if (const auto cron = scheduleCronSettings(row)) {
        std::optional<std::int64_t> anchor;
        const auto consider = [&](const std::optional<std::string>& iso) {
            if (!iso) return;
            if (const auto ms = parseIsoMs(*iso)) {
                if (!anchor || *ms > *anchor) anchor = ms;
            }
        };
        consider(row.createdAt);
        consider(row.cursor);
        consider(row.lastFiredAt);
        if (!anchor) return std::nullopt;
        const auto next = nextCronFireMs(cron->expr, cron->timezone, *anchor, tzCache);
        if (!next) return std::nullopt;
        ScheduleTiming out;
        out.mode = ScheduleTiming::Mode::Cron;
        out.cron = *cron;
        out.nextFireAtMs = *next;
        return out;
    }

    // SCH-LOCK-1: reject <= 0, non-finite, or out-of-range interval / initial delay values
    // and use checked int64 addition so no UBSan overflow or negative timestamp wrap can occur.
    const auto intervalSeconds = readStrictNumber(row.config, "interval_seconds", kDefaultIntervalSeconds);
    if (!intervalSeconds || *intervalSeconds <= 0.0 || *intervalSeconds > kMaxIntervalSeconds) {
        return std::nullopt;
    }
    const std::int64_t intervalMs =
        std::max<std::int64_t>(1, static_cast<std::int64_t>(std::llround(*intervalSeconds * 1000.0)));
    if (row.lastFiredAt) {
        if (const auto lastMs = parseIsoMs(*row.lastFiredAt)) {
            const auto nextMs = checkedAddInt64(*lastMs, intervalMs);
            if (!nextMs) return std::nullopt;
            ScheduleTiming out;
            out.mode = ScheduleTiming::Mode::Interval;
            out.intervalSeconds = *intervalSeconds;
            out.intervalMs = intervalMs;
            out.nextFireAtMs = *nextMs;
            return out;
        }
    }
    const auto createdMs = parseIsoMs(row.createdAt);
    if (!createdMs) return std::nullopt;
    const auto initialDelaySeconds = readStrictNumber(row.config, "initial_delay_seconds", 0.0);
    if (!initialDelaySeconds || *initialDelaySeconds < 0.0 || *initialDelaySeconds > kMaxInitialDelaySeconds) {
        return std::nullopt;
    }
    const std::int64_t initialDelayMs =
        std::max<std::int64_t>(0, static_cast<std::int64_t>(std::llround(*initialDelaySeconds * 1000.0)));
    const bool emitOnStart = readBool(row.config, "emit_on_start", true);
    const auto withDelay = checkedAddInt64(*createdMs, initialDelayMs);
    if (!withDelay) return std::nullopt;
    const auto nextMs = checkedAddInt64(*withDelay, emitOnStart ? 0 : intervalMs);
    if (!nextMs) return std::nullopt;
    ScheduleTiming out;
    out.mode = ScheduleTiming::Mode::Interval;
    out.intervalSeconds = *intervalSeconds;
    out.intervalMs = intervalMs;
    out.nextFireAtMs = *nextMs;
    return out;
}

std::optional<std::string> nextFireAtIso(const ScheduleRowView& row, TimeZoneCache* tzCache) {
    if (row.kind != kScheduleKind || !row.enabled) return std::nullopt;
    const auto timing = computeScheduleTiming(row, tzCache);
    if (!timing) return std::nullopt;
    return isoFromMs(timing->nextFireAtMs);
}

std::optional<double> scheduleIntervalSeconds(const ScheduleRowView& row) {
    if (row.kind != kScheduleKind) return std::nullopt;
    if (scheduleCronSettings(row)) return std::nullopt;
    const auto intervalSeconds = readStrictNumber(row.config, "interval_seconds", kDefaultIntervalSeconds);
    if (!intervalSeconds || *intervalSeconds <= 0.0 || *intervalSeconds > kMaxIntervalSeconds) {
        return std::nullopt;
    }
    return intervalSeconds;
}

namespace detail {

std::size_t cachedTimeZoneCountForTest() {
    // Static mutable timezone cache was replaced by instance-owned TimeZoneCache (Rule 14).
    return 0;
}

} // namespace detail

} // namespace nodetool::daemon::server::triggers
