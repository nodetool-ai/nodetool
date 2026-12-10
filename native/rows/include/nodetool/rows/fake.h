#pragma once

#include <nodetool/rows/rows.h>

#include <cstddef>
#include <memory>
#include <string>

namespace nodetool::rows::fake {

// Thread-safe scripted row store. State's mutex guards rows, documents, watches, and faults.
class RowServer {
public:
    struct State;
    RowServer();
    ~RowServer();
    RowServer(const RowServer&) = delete;
    RowServer& operator=(const RowServer&) = delete;

    // Inserts or replaces a row JSON object string for (kind, id).
    void put(Kind kind, std::string id, std::string body, std::string projectId = {});
    void remove(Kind kind, const std::string& id);
    void putDocument(DocumentKind kind, std::string id, std::string body);
    // The next read fails with `code`.
    void failNext(Errc code);
    // Held reads wait on the work lane until released or stopped.
    void hold(bool on);
    // Delivers a row event to matching watch() subscribers on their receivers.
    void publish(RowEvent event);

    bool reading() const;
    std::size_t reads() const;

private:
    friend std::unique_ptr<Rows> make(struct FakeOptions, RowGrants);
    // The script driver and fake backend jobs independently retain the rows.
    std::shared_ptr<State> m_state;
};

// Value options. An external owner can pass `work` to retry shutdown after destruction.
struct FakeOptions {
    std::shared_ptr<Lane> work;
    std::string instanceId = "fake";
    std::shared_ptr<RowServer> server;
};

std::unique_ptr<Rows> make(FakeOptions options, RowGrants grants);

} // namespace nodetool::rows::fake
