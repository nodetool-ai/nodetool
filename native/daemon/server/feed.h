#pragma once

#include "nodetool/daemon/wire/messages.h"

#include <cstdint>
#include <deque>
#include <functional>
#include <map>
#include <optional>
#include <string>
#include <vector>

// The change feed of daemon.md 4.6: sequence numbers, the replay ring and the subscriptions.
namespace nodetool::daemon::server {

inline constexpr std::size_t kFeedRingEvents = 4096;
inline constexpr std::uint64_t kFeedQuietMark = 1024;
inline constexpr std::size_t kFeedMaxSingleDeltaBytes = 256U * 1024U;
inline constexpr std::size_t kFeedMaxRingDeltaBytes = 16U * 1024U * 1024U;

// One frame for one connection.
struct FeedFrame {
    std::uint64_t connection = 0;
    wire::EventFrame frame;
};

// IO thread only: no lock. The IO thread owns the ring and the subscriptions,
// so a subscribe registers and copies its replay in one step, and no event
// falls between the replay and live delivery.
class Feed {
public:
    explicit Feed(std::string epoch, std::size_t ringEvents = kFeedRingEvents, std::uint64_t quietMark = kFeedQuietMark,
                  std::size_t maxRingDeltaBytes = kFeedMaxRingDeltaBytes,
                  std::size_t maxSingleDeltaBytes = kFeedMaxSingleDeltaBytes)
        : m_epoch(std::move(epoch)), m_ringEvents(ringEvents), m_quietMark(quietMark),
          m_maxRingDeltaBytes(maxRingDeltaBytes), m_maxSingleDeltaBytes(maxSingleDeltaBytes) {}

    const std::string& epoch() const noexcept { return m_epoch; }
    // The seq of the newest event. 0 before the first one.
    std::uint64_t head() const noexcept { return m_head; }
    wire::Cursor cursor() const { return {m_epoch, m_head}; }
    std::size_t ringDeltaBytes() const noexcept { return m_ringDeltaBytes; }
    std::size_t ringSize() const noexcept { return m_ring.size(); }

    // The grant check of daemon.md 5.4 for one connection and one event. An
    // event it refuses is no event for that connection: the subscription's
    // `prev` chain does not count it. Empty: every event passes.
    using Allowed = std::function<bool(std::uint64_t connection, const wire::ChangeEvent& event)>;

    struct Subscribed {
        wire::SubscribeResult result;
        // The replay, then a mark at head when the replay does not end there.
        std::vector<wire::EventFrame> frames;
    };
    // `ownerId` is the session's user: a subscription sees only that owner's events.
    Subscribed subscribe(std::uint64_t connection, std::string ownerId, const wire::SubscribeParams& params,
                         const Allowed& allowed = {});
    bool unsubscribe(std::uint64_t connection, std::uint64_t sub);
    void dropConnection(std::uint64_t connection);

    // Numbers `event` and returns one frame for each subscription it matches,
    // and a mark for each quiet subscription that fell 1024 behind.
    std::vector<FeedFrame> publish(wire::ChangeEvent event, const Allowed& allowed = {});

    // The baseline after a queue overflow: a kind-wide resync at head. The
    // subscription's chain continues from it. Nullopt for an unknown subscription.
    std::optional<wire::EventFrame> baseline(std::uint64_t connection, std::uint64_t sub);

    // The subscriptions of a connection, with their filters.
    std::vector<std::pair<std::uint64_t, wire::SubscribeParams>> filtersOf(std::uint64_t connection) const;
    // Closes a subscription the session's grants no longer cover (5.5): the
    // one frame whose change is `revoked`. Nullopt for an unknown subscription.
    std::optional<wire::EventFrame> revoke(std::uint64_t connection, std::uint64_t sub);

    std::size_t subscriptions() const noexcept { return m_subs.size(); }
    std::size_t subscriptionsOf(std::uint64_t connection) const;
    // Fault hook: breaks the `prev` chain of the connection's subscriptions.
    void breakChainForTest(std::uint64_t connection);

private:
    struct Sub {
        std::uint64_t connection = 0;
        std::string ownerId;
        wire::SubscribeParams filter;
        std::uint64_t lastSent = 0;
    };
    struct Entry {
        std::uint64_t seq = 0;
        wire::ChangeEvent event;
    };
    bool matches(const Sub& sub, const wire::ChangeEvent& event) const;

    const std::string m_epoch;
    const std::size_t m_ringEvents;
    const std::uint64_t m_quietMark;
    const std::size_t m_maxRingDeltaBytes;
    const std::size_t m_maxSingleDeltaBytes;
    std::uint64_t m_head = 0;
    std::size_t m_ringDeltaBytes = 0;
    std::deque<Entry> m_ring;
    std::map<std::uint64_t, Sub> m_subs;  // by subscription id, which is unique for the run
    std::uint64_t m_nextSub = 1;
};

} // namespace nodetool::daemon::server
