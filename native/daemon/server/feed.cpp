#include "feed.h"

#include <algorithm>

namespace nodetool::daemon::server {

namespace {
std::string_view normalizeFeedKind(std::string_view kind) noexcept {
    return kind == "sketch" ? std::string_view("image_document") : kind;
}
} // namespace

bool Feed::matches(const Sub& sub, const wire::ChangeEvent& event) const {
    const std::string_view eventKind = normalizeFeedKind(event.kind);
    const auto& kinds = sub.filter.kinds;
    if (std::none_of(kinds.begin(), kinds.end(), [eventKind](const std::string& k) { return normalizeFeedKind(k) == eventKind; })) {
        return false;
    }
    // Owner isolation: an event with no owner passes only as a kind-wide resync.
    if (event.ownerId.empty() ? !(event.change == wire::Change::Resync && event.id.empty()) : event.ownerId != sub.ownerId) {
        return false;
    }
    // A kind-wide event has no id and no project, and reaches every filter of the kind.
    if (sub.filter.id && !event.id.empty() && *sub.filter.id != event.id) return false;
    if (sub.filter.projectId && event.projectId && *sub.filter.projectId != *event.projectId) return false;
    return true;
}

Feed::Subscribed Feed::subscribe(std::uint64_t connection, std::string ownerId, const wire::SubscribeParams& params,
                                 const Allowed& allowed) {
    Sub sub{connection, std::move(ownerId), params, m_head};
    sub.filter.since.reset();
    const std::uint64_t id = m_nextSub++;
    Subscribed out;
    out.result = {id, m_epoch, m_head, false};
    if (params.since) {
        // The oldest cursor the ring can replay from: one before its first event.
        const std::uint64_t floor = m_ring.empty() ? m_head : m_ring.front().seq - 1;
        const bool inRing = params.since->epoch == m_epoch && params.since->seq >= floor && params.since->seq <= m_head;
        if (!inRing) {
            out.result.resync = true;
        } else {
            sub.lastSent = params.since->seq;
            for (const auto& entry : m_ring) {
                if (entry.seq <= params.since->seq || !matches(sub, entry.event)) continue;
                if (allowed && !allowed(connection, entry.event)) continue;
                out.frames.push_back({id, entry.seq, sub.lastSent, entry.event});
                sub.lastSent = entry.seq;
            }
            if (sub.lastSent != m_head) {
                out.frames.push_back({id, m_head, sub.lastSent, std::nullopt});
                sub.lastSent = m_head;
            }
        }
    }
    m_subs.emplace(id, std::move(sub));
    return out;
}

bool Feed::unsubscribe(std::uint64_t connection, std::uint64_t sub) {
    const auto it = m_subs.find(sub);
    if (it == m_subs.end() || it->second.connection != connection) return false;
    m_subs.erase(it);
    return true;
}

void Feed::dropConnection(std::uint64_t connection) {
    std::erase_if(m_subs, [connection](const auto& entry) { return entry.second.connection == connection; });
}

std::vector<FeedFrame> Feed::publish(wire::ChangeEvent event, const Allowed& allowed) {
    // Ephemeral UI hints (documents.uiHint) fan out directly to live subscribers
    // without advancing m_head or buffering in m_ring (D2 §5, Q6). Preserving
    // seq == prev == sub.lastSent keeps every subscriber's prev-chain intact.
    if (event.change == wire::Change::UiHint) {
        std::vector<FeedFrame> out;
        for (auto& [id, sub] : m_subs) {
            if (matches(sub, event) && (!allowed || allowed(sub.connection, event))) {
                out.push_back({sub.connection, {id, sub.lastSent, sub.lastSent, event}});
            }
        }
        return out;
    }

    // Enforce the 256 KiB single-event delta cap before live fanout and ring storage (D2 §5).
    if (event.deltaJson && event.deltaJson->size() > m_maxSingleDeltaBytes) {
        event.deltaJson.reset();
        event.deltaOmitted = true;
    }

    const std::uint64_t seq = ++m_head;
    std::vector<FeedFrame> out;
    for (auto& [id, sub] : m_subs) {
        if (matches(sub, event) && (!allowed || allowed(sub.connection, event))) {
            out.push_back({sub.connection, {id, seq, sub.lastSent, event}});
            sub.lastSent = seq;
        } else if (seq > sub.lastSent && seq - sub.lastSent >= m_quietMark) {
            // A quiet subscription: the mark keeps its cursor inside the ring.
            out.push_back({sub.connection, {id, seq, sub.lastSent, std::nullopt}});
            sub.lastSent = seq;
        }
    }

    const std::size_t addedDeltaBytes = event.deltaJson ? event.deltaJson->size() : 0U;
    m_ring.push_back({seq, std::move(event)});
    m_ringDeltaBytes += addedDeltaBytes;

    while (m_ring.size() > m_ringEvents) {
        if (m_ring.front().event.deltaJson) {
            m_ringDeltaBytes -= m_ring.front().event.deltaJson->size();
        }
        m_ring.pop_front();
    }

    // Enforce the 16 MiB total ring delta budget (D2 §5): evict oldest ring entries'
    // pre-serialized deltaJson while preserving ring headers and setting deltaOmitted = true.
    if (m_ringDeltaBytes > m_maxRingDeltaBytes) {
        for (auto& entry : m_ring) {
            if (m_ringDeltaBytes <= m_maxRingDeltaBytes) break;
            if (!entry.event.deltaJson) continue;
            m_ringDeltaBytes -= entry.event.deltaJson->size();
            entry.event.deltaJson.reset();
            entry.event.deltaOmitted = true;
        }
    }
    return out;
}

std::optional<wire::EventFrame> Feed::baseline(std::uint64_t connection, std::uint64_t sub) {
    const auto it = m_subs.find(sub);
    if (it == m_subs.end() || it->second.connection != connection) return std::nullopt;
    wire::ChangeEvent resync;
    resync.kind = it->second.filter.kinds.empty() ? std::string() : it->second.filter.kinds.front();
    resync.change = wire::Change::Resync;
    resync.ownerId = it->second.ownerId;
    wire::EventFrame frame{sub, m_head, it->second.lastSent, std::move(resync)};
    it->second.lastSent = m_head;
    return frame;
}

std::vector<std::pair<std::uint64_t, wire::SubscribeParams>> Feed::filtersOf(std::uint64_t connection) const {
    std::vector<std::pair<std::uint64_t, wire::SubscribeParams>> out;
    for (const auto& [id, sub] : m_subs) {
        if (sub.connection == connection) out.emplace_back(id, sub.filter);
    }
    return out;
}

std::optional<wire::EventFrame> Feed::revoke(std::uint64_t connection, std::uint64_t sub) {
    const auto it = m_subs.find(sub);
    if (it == m_subs.end() || it->second.connection != connection) return std::nullopt;
    wire::ChangeEvent revoked;
    revoked.kind = it->second.filter.kinds.empty() ? std::string() : it->second.filter.kinds.front();
    revoked.change = wire::Change::Revoked;
    revoked.ownerId = it->second.ownerId;
    wire::EventFrame frame{sub, m_head, it->second.lastSent, std::move(revoked)};
    m_subs.erase(it);
    return frame;
}

std::size_t Feed::subscriptionsOf(std::uint64_t connection) const {
    return static_cast<std::size_t>(std::count_if(m_subs.begin(), m_subs.end(), [connection](const auto& entry) {
        return entry.second.connection == connection;
    }));
}

void Feed::breakChainForTest(std::uint64_t connection) {
    for (auto& [id, sub] : m_subs) {
        if (sub.connection == connection) sub.lastSent += 1000000;
    }
}

} // namespace nodetool::daemon::server
