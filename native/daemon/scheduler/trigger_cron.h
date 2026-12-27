#pragma once

#include <nlohmann/json.hpp>

#include <cstdint>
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
std::optional<std::string> cronTimezoneError(std::string_view timezone);
// First validation error for expr or timezone, or nullopt when valid.
std::optional<std::string> cronScheduleError(std::string_view expr, std::string_view timezone);

// Epoch milliseconds of the first fire strictly after `afterMs`, or nullopt.
std::optional<std::int64_t> nextCronFireMs(std::string_view expr, std::string_view timezone, std::int64_t afterMs);

// ISO-8601 UTC timestamp helpers (YYYY-MM-DDTHH:MM:SS(.mmm)Z).
std::optional<std::int64_t> parseIsoMs(std::string_view iso);
std::string isoFromMs(std::int64_t epochMs);

// Cron settings of a schedule registration, or nullopt for an interval/other kind.
std::optional<CronSettings> scheduleCronSettings(const ScheduleRowView& row);
// Next due timing for a schedule registration, or nullopt when unschedulable.
std::optional<ScheduleTiming> computeScheduleTiming(const ScheduleRowView& row);
// ISO-8601 next fire time for an enabled schedule registration, or nullopt.
std::optional<std::string> nextFireAtIso(const ScheduleRowView& row);
// Interval seconds for an interval schedule registration, or nullopt for cron/other kinds.
std::optional<double> scheduleIntervalSeconds(const ScheduleRowView& row);

namespace detail {
// Returns the number of cached timezone entries (used by unit tests to verify cache bounds).
std::size_t cachedTimeZoneCountForTest();
} // namespace detail

} // namespace nodetool::daemon::server::triggers
