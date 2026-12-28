#pragma once

#include <nlohmann/json.hpp>

#include <cstdint>
#include <memory>
#include <optional>
#include <string>
#include <string_view>

// 5-field Vixie cron and interval schedule timing for daemon triggers.
// Matches packages/nodes-utils/src/cron-schedule.ts and
// packages/websocket/src/triggers/schedule-timing.ts.
namespace nodetool::daemon::server::triggers {

inline constexpr std::string_view kScheduleKind = "schedule";
inline constexpr std::string_view kDefaultCronExpr = "0 8 * * 1-5";
inline constexpr std::string_view kDefaultCronTz = "UTC";
inline constexpr double kDefaultIntervalSeconds = 60.0;
inline constexpr double kMaxIntervalSeconds = 315'360'000.0;      // 10 years
inline constexpr double kMaxInitialDelaySeconds = 315'360'000.0;  // 10 years

// Bounded, instance-owned IANA timezone cache (no static mutable state, Rule 14).
// Thread-safe: internal mutex guards the valid-zone map and bounded negative cache.
class TimeZoneCache {
public:
    TimeZoneCache();
    ~TimeZoneCache();
    TimeZoneCache(const TimeZoneCache&) = delete;
    TimeZoneCache& operator=(const TimeZoneCache&) = delete;

    struct Impl;
    Impl& impl() noexcept { return *m_impl; }

private:
    std::unique_ptr<Impl> m_impl;
};

struct CronSettings {
    std::string expr;
    std::string timezone;
};

struct ScheduleTiming {
    enum class Mode { Interval, Cron };
    Mode mode = Mode::Interval;
    double intervalSeconds = kDefaultIntervalSeconds;
    std::int64_t intervalMs = 60000;
    CronSettings cron;
    std::int64_t nextFireAtMs = 0;
};

struct ScheduleRowView {
    std::string kind;
    nlohmann::json config;
    bool enabled = false;
    std::string createdAt;
    std::optional<std::string> cursor;
    std::optional<std::string> lastFiredAt;
};

// Validates a 5-field cron expression. Empty optional means valid.
std::optional<std::string> cronExprError(std::string_view expr);
// Validates an IANA timezone name. Empty optional means valid.
std::optional<std::string> cronTimezoneError(std::string_view timezone, TimeZoneCache* tzCache = nullptr);
// First validation error for expr or timezone, or nullopt when valid.
std::optional<std::string> cronScheduleError(std::string_view expr, std::string_view timezone, TimeZoneCache* tzCache = nullptr);
// Validates interval_seconds and initial_delay_seconds for an interval schedule.
std::optional<std::string> intervalScheduleError(const nlohmann::json& config);

// Epoch milliseconds of the first fire strictly after `afterMs`, or nullopt.
std::optional<std::int64_t> nextCronFireMs(std::string_view expr, std::string_view timezone, std::int64_t afterMs,
                                           TimeZoneCache* tzCache = nullptr);

// ISO-8601 UTC timestamp helpers (YYYY-MM-DDTHH:MM:SS(.mmm)Z).
std::optional<std::int64_t> parseIsoMs(std::string_view iso);
std::string isoFromMs(std::int64_t epochMs);

// Cron settings of a schedule registration, or nullopt for an interval/other kind.
std::optional<CronSettings> scheduleCronSettings(const ScheduleRowView& row);
// Next due timing for a schedule registration, or nullopt when unschedulable.
std::optional<ScheduleTiming> computeScheduleTiming(const ScheduleRowView& row, TimeZoneCache* tzCache = nullptr);
// ISO-8601 next fire time for an enabled schedule registration, or nullopt.
std::optional<std::string> nextFireAtIso(const ScheduleRowView& row, TimeZoneCache* tzCache = nullptr);
// Interval seconds for an interval schedule registration, or nullopt for cron/other kinds or invalid config.
std::optional<double> scheduleIntervalSeconds(const ScheduleRowView& row);

namespace detail {
// Returns the number of cached timezone entries (used by unit tests to verify cache bounds).
std::size_t cachedTimeZoneCountForTest();
} // namespace detail

} // namespace nodetool::daemon::server::triggers
