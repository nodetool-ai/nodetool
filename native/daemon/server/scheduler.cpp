#include "scheduler.h"

#include <algorithm>
#include <set>
#include <utility>

namespace nodetool::daemon::server {

std::uint64_t WriteScheduler::enqueue(WriteJob job) {
    if (m_stopped) return 0;
    job.writeSeq = m_nextSeq++;
    const std::uint64_t seq = job.writeSeq;
    m_jobs.push_back(std::move(job));
    return seq;
}

std::optional<WriteJob> WriteScheduler::take(const std::function<bool(const WriteJob&)>& canStart) {
    if (m_busy || m_stopped) return std::nullopt;
    std::set<std::string_view> earlierKeys;
    auto best = m_jobs.end();
    for (auto it = m_jobs.begin(); it != m_jobs.end(); ++it) {
        // Only the first waiting job of a key can run: the others wait for it.
        if (!earlierKeys.insert(it->key).second) continue;
        if (!it->ready) continue;
        if (canStart && !canStart(*it)) continue;
        if (best == m_jobs.end() || it->priority < best->priority) best = it;
    }
    if (best == m_jobs.end()) return std::nullopt;
    WriteJob job = std::move(*best);
    m_jobs.erase(best);
    m_busy = true;
    return job;
}

bool WriteScheduler::markReady(std::uint64_t writeSeq) noexcept {
    const auto it = std::find_if(m_jobs.begin(), m_jobs.end(), [writeSeq](const WriteJob& job) {
        return job.writeSeq == writeSeq;
    });
    if (it == m_jobs.end()) return false;
    it->ready = true;
    return true;
}

std::optional<WriteJob> WriteScheduler::remove(std::uint64_t writeSeq) {
    const auto it = std::find_if(m_jobs.begin(), m_jobs.end(), [writeSeq](const WriteJob& job) {
        return job.writeSeq == writeSeq;
    });
    if (it == m_jobs.end()) return std::nullopt;
    WriteJob job = std::move(*it);
    m_jobs.erase(it);
    return job;
}

std::optional<WriteJob> WriteScheduler::cancel(std::uint64_t connection, std::uint64_t requestId) {
    const auto it = std::find_if(m_jobs.begin(), m_jobs.end(), [&](const WriteJob& job) {
        return job.connection == connection && job.requestId == requestId;
    });
    if (it == m_jobs.end()) return std::nullopt;
    WriteJob job = std::move(*it);
    m_jobs.erase(it);
    return job;
}

std::vector<WriteJob> WriteScheduler::dropConnection(std::uint64_t connection) {
    std::vector<WriteJob> dropped;
    for (auto it = m_jobs.begin(); it != m_jobs.end();) {
        if (it->connection == connection) {
            dropped.push_back(std::move(*it));
            it = m_jobs.erase(it);
        } else {
            ++it;
        }
    }
    return dropped;
}

std::vector<WriteJob> WriteScheduler::stop() {
    m_stopped = true;
    std::vector<WriteJob> waiting(std::make_move_iterator(m_jobs.begin()), std::make_move_iterator(m_jobs.end()));
    m_jobs.clear();
    return waiting;
}

} // namespace nodetool::daemon::server
