#pragma once

#include <nodetool/runs/runs.h>

#include <cstddef>
#include <memory>
#include <string>
#include <vector>

namespace nodetool::runs::fake {

// Thread-safe scripted run backend. State's mutex guards jobs, scripts, the
// link state and the recorded commands.
class RunServer {
public:
    struct State;
    RunServer();
    ~RunServer();
    RunServer(const RunServer&) = delete;
    RunServer& operator=(const RunServer&) = delete;

    // Whether admits() accepts requests. Default true.
    void setAdmits(bool admits);
    // The next start fails with `code`.
    void failNextStart(Errc code);
    // Delivers `json` as a message of `jobId` to watchers. The calling thread
    // is the backend's event thread for this message.
    void emit(const std::string& jobId, std::string json);
    // The link drops: watchLink gets Reconnecting with attempt 1.
    void dropLink();
    // The link returns: watchLink gets Ready, and every job still in flight
    // gets a job_resumed message with status "running" and its last job_seq.
    void restoreLink();

    std::vector<std::string> jobs() const;
    std::vector<std::string> cancelled() const;
    // "<job>/<node>=<properties>" for every updateNode.
    std::vector<std::string> updates() const;
    std::vector<RunRequest> requests() const;

private:
    friend std::unique_ptr<Runs> make(struct FakeOptions);
    // The script driver and backend jobs independently retain the state.
    std::shared_ptr<State> m_state;
};

// Value options. `work` lets an external owner retry shutdown after destruction.
struct FakeOptions {
    std::shared_ptr<Lane> work;
    std::shared_ptr<RunServer> server;
};

std::unique_ptr<Runs> make(FakeOptions options);

} // namespace nodetool::runs::fake
