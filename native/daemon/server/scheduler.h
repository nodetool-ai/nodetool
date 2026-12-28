#pragma once

#include "file_batch.h"
#include "nodetool/core/result.h"
#include "nodetool/daemon/wire/messages.h"

#include <cstdint>
#include <deque>
#include <functional>
#include <optional>
#include <string>
#include <vector>

// The write scheduler of daemon.md 4.9 (D12).
namespace nodetool::daemon::server {

// One accepted write, or a lane read that takes the token. A value: the
// scheduler owns it while it waits, then the daemon while it runs.
struct WriteJob {
    std::uint64_t writeSeq = 0;  // set by enqueue
    std::uint64_t connection = 0;
    std::uint64_t requestId = 0;
    // (kind, id) of a document as "kind:id", "setting", "secret:<name>", "asset:<id>", "project:<id>".
    std::string key;
    Priority priority = Priority::Default;
    // Its response carries a payload, so it starts only while its connection can take one (4.7).
    bool payloadOperation = false;
    // False while a job has reserved its per-key position in WriteScheduler but is waiting
    // on off-token preparation (e.g. master-key load or PBKDF2 derivation in SecretsService).
    // While false, later jobs with the same key wait behind it, while other keys proceed.
    bool ready = true;
    // The rest is opaque to the scheduler.
    std::string method;
    std::string procedure;
    std::string userId;
    std::string input;
    std::string writerInstance;
    std::string mutationId;
    // The write can touch a project file: the folder roots are refreshed first (D13).
    bool refreshRoots = false;
    // Whether the session that submitted this job is trusted (5.1).
    bool trusted = false;
    // Whether the session holds assets.write "bytes" / "metadata" grants (for exact-path overwrite & atomic replace).
    bool canWriteBytes = false;
    bool canWriteMetadata = false;
    // Target SQL database for sql.v1 operations ("main" or "vectors", Q6).
    std::string database = "main";
    // Pre-validated write events published in request order after commit (T1/T8).
    std::vector<wire::ChangeEvent> events;
    // Pre-validated file operations for file-bearing SQL batch commits (T3).
    std::vector<filebatch::FileOp> files;
    std::string payload;
};

// Orders every job that reaches the write lane. IO thread only: no lock.
//
// Rules: one token, so one job runs at a time and holds the token until it has
// settled. A job waits for every earlier job with its key, whatever its
// priority. Among different keys the order is priority, then writeSeq.
class WriteScheduler {
public:
    // Accepts the job and returns its writeSeq. After stop() it returns 0 and accepts nothing.
    std::uint64_t enqueue(WriteJob job);
    // The job to release now, with the token. Nullopt while the token is out or
    // no job may start. `canStart` is false for a job that must wait for its
    // connection: it keeps its place in its key's order, so later jobs with
    // its key wait behind it.
    std::optional<WriteJob> take(const std::function<bool(const WriteJob&)>& canStart);
    // The released job has settled: the token is back.
    void settled() noexcept { m_busy = false; }
    bool busy() const noexcept { return m_busy; }
    // Marks a waiting job with `writeSeq` ready to run. Returns false if no longer waiting.
    bool markReady(std::uint64_t writeSeq) noexcept;
    // Removes a waiting job by its `writeSeq`.
    std::optional<WriteJob> remove(std::uint64_t writeSeq);
    // Removes a job that still waits (4.7, cancel).
    std::optional<WriteJob> cancel(std::uint64_t connection, std::uint64_t requestId);
    // Removes the waiting jobs of a closed connection (6.4, client crash).
    std::vector<WriteJob> dropConnection(std::uint64_t connection);
    // Step 3 of the exit (6.3): returns every waiting job and accepts no more.
    std::vector<WriteJob> stop();
    bool stopped() const noexcept { return m_stopped; }
    std::size_t waiting() const noexcept { return m_jobs.size(); }

private:
    std::deque<WriteJob> m_jobs;  // in writeSeq order
    std::uint64_t m_nextSeq = 1;
    bool m_busy = false;
    bool m_stopped = false;
};

} // namespace nodetool::daemon::server
